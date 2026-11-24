// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Cfq.Core;

namespace Cfq.EfCore;

/// <summary>
/// The TableSchema wire JSON with one fixed key order: name, columns
/// (name, qsType, nullable, description), primaryKey, provenance. "qsType" is the wire key and the
/// jsii member in one name (it was "type"; "type" is a Go reserved word). "nullable" is always
/// written, and an unset nullable is written as true (unset means nullable); "description" only when
/// present, "primaryKey" only when non-empty, "provenance" when present. JsonObject keeps insertion
/// order, which is what makes the order fixed. The encoder is the hand-written SupplementaryPlaneEncoder
/// below: the default encoder escapes every non-ASCII character as a backslash-u sequence, and EVERY
/// built-in encoder, UnsafeRelaxedJsonEscaping and one built from TextEncoderSettings over
/// UnicodeRanges.All included, escapes every supplementary-plane scalar, because the allowed-ranges
/// model is BMP-only; so the golden's 📦_count would be written as the two escaped surrogate code units
/// D83D and DCE6 followed by _count, which parses to the same tree but is not the same bytes as Jackson
/// (raw UTF-8) or Go. The subclass encodes exactly the quote, the backslash and the C0 controls (the five
/// short forms, else a backslash, u and four LOWERCASE hex digits) and passes every other scalar, a valid
/// surrogate pair included, through raw, which is the one escape rule of the eight writers.
/// </summary>
internal static class TableSchemaJson
{
    private static readonly JsonSerializerOptions Compact = new()
    {
        WriteIndented = false,
        Encoder = SupplementaryPlaneEncoder.Instance, // only " \ and U+0000..U+001F are escaped; the rest is raw
    };

    /// <summary>
    /// The hand-written JavaScriptEncoder behind the wire form. WillEncode is the truth; the other three
    /// overrides are the abstract members TextEncoder requires, written in its terms: the first index that
    /// needs encoding (surrogate pairs decoded, never split), the escape of one scalar into the caller's
    /// char buffer, and the longest escape (six characters). System.Text.Json calls the base class's UTF-8
    /// helpers, which route through these. Every escape is assembled from parts so that no backslash-u
    /// text sits in this source for a tool to materialize.
    /// </summary>
    internal sealed class SupplementaryPlaneEncoder : JavaScriptEncoder
    {
        public static readonly SupplementaryPlaneEncoder Instance = new();

        public override int MaxOutputCharactersPerInputCharacter => 6;

        private static char LowerHexDigit(int value) => (char)(value < 10 ? '0' + value : 'a' + value - 10);

        public override bool WillEncode(int unicodeScalar) =>
            unicodeScalar == '"' || unicodeScalar == '\\' || unicodeScalar < 0x20;

        public override unsafe int FindFirstCharacterToEncode(char* text, int textLength)
        {
            for (var i = 0; i < textLength; i++)
            {
                var c = text[i];
                if (char.IsHighSurrogate(c) && i + 1 < textLength && char.IsLowSurrogate(text[i + 1]))
                {
                    i++; // a valid pair is one scalar above U+FFFF and is never encoded
                    continue;
                }
                if (WillEncode(c))
                {
                    return i;
                }
            }
            return -1;
        }

        public override unsafe bool TryEncodeUnicodeScalar(int unicodeScalar, char* buffer, int bufferLength, out int numberOfCharactersWritten)
        {
            if (!WillEncode(unicodeScalar))
            {
                numberOfCharactersWritten = 0;
                return false;
            }
            string escape = unicodeScalar switch
            {
                '"' => "\\\"",
                '\\' => "\\\\",
                '\b' => "\\b",
                '\f' => "\\f",
                '\n' => "\\n",
                '\r' => "\\r",
                '\t' => "\\t",
                _ => "\\" + "u00" + LowerHexDigit((unicodeScalar >> 4) & 0xF) + LowerHexDigit(unicodeScalar & 0xF),
            };
            if (escape.Length > bufferLength)
            {
                numberOfCharactersWritten = 0;
                return false;
            }
            for (var i = 0; i < escape.Length; i++)
            {
                buffer[i] = escape[i];
            }
            numberOfCharactersWritten = escape.Length;
            return true;
        }
    }

    public static string Write(ITableSchema schema)
    {
        var root = new JsonObject { ["name"] = schema.Name };
        var columns = new JsonArray();
        foreach (var c in schema.Columns)
        {
            var col = new JsonObject
            {
                ["name"] = c.Name,
                ["qsType"] = c.QsType.ToString(),
                ["nullable"] = c.Nullable ?? true, // unset (null) means nullable
            };
            if (!string.IsNullOrEmpty(c.Description))
            {
                col["description"] = c.Description;
            }
            columns.Add(col);
        }
        root["columns"] = columns;
        if (schema.PrimaryKey is { Length: > 0 })
        {
            root["primaryKey"] = new JsonArray(schema.PrimaryKey.Select(k => (JsonNode?)k).ToArray());
        }
        if (schema.Provenance is not null)
        {
            root["provenance"] = new JsonObject
            {
                ["adapter"] = schema.Provenance.Adapter,
                ["source"] = schema.Provenance.Source,
            };
        }
        return root.ToJsonString(Compact);
    }
}
