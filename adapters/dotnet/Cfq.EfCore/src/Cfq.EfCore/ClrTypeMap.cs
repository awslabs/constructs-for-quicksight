// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using Cfq.Core;

namespace Cfq.EfCore;

/// <summary>
/// CLR store type to QuickSight input column type. Nullable&lt;T&gt; is unwrapped first. Every entry is
/// deliberate; a type outside the table returns null and the caller refuses the column. Guid is the
/// the one documented exception to "no adapter guesses STRING": its canonical text form is
/// unambiguous. TimeOnly and TimeSpan are refused because QuickSight has no time-of-day type and no
/// measurement says how a time-only column declared DATETIME ingests (the overrides dictionary is the
/// remedy). JsonDocument and JsonElement map to JSON (a column the ORM itself types as JSON); JSON spelled
/// only as store type text on a string stays STRING. ulong is refused because it overflows QuickSight's signed 64-bit INTEGER at values >= 2^63
/// (rule for every adapter: unsigned 64-bit types are refused, every narrower integer maps).
/// </summary>
internal static class ClrTypeMap
{
    public static QsType? Map(Type clrType)
    {
        var t = Nullable.GetUnderlyingType(clrType) ?? clrType;
        if (t == typeof(int) || t == typeof(long) || t == typeof(short) || t == typeof(byte)
            || t == typeof(sbyte) || t == typeof(uint) || t == typeof(ushort))
        {
            return QsType.INTEGER;
        }
        if (t == typeof(decimal) || t == typeof(double) || t == typeof(float))
        {
            return QsType.DECIMAL;
        }
        if (t == typeof(string) || t == typeof(Guid))
        {
            return QsType.STRING;
        }
        if (t == typeof(System.Text.Json.JsonDocument) || t == typeof(System.Text.Json.JsonElement))
        {
            return QsType.JSON; // the type the provider itself maps to a JSON column
        }
        if (t == typeof(bool))
        {
            return QsType.BOOLEAN;
        }
        if (t == typeof(DateTime) || t == typeof(DateTimeOffset) || t == typeof(DateOnly))
        {
            return QsType.DATETIME;
        }
        return null;
    }
}
