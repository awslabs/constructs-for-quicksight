// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import com.fasterxml.jackson.core.JsonFactoryBuilder;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.SerializableString;
import com.fasterxml.jackson.core.io.CharacterEscapes;
import com.fasterxml.jackson.core.io.SerializedString;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import software.amazon.constructsforquicksight.core.ColumnSchema;
import software.amazon.constructsforquicksight.core.TableSchema;

/**
 * The TableSchema wire JSON, with one fixed key order: name, columns
 * (name, qsType, nullable, description), primaryKey, provenance. "qsType" is the wire key and the
 * jsii member in one name (it was "type"; "type" is a Go reserved word). "nullable" is always written,
 * and an unset nullable is written as true (unset means nullable); "description" only when present,
 * "primaryKey" only when non-empty, "provenance" when present. Jackson's ObjectNode keeps insertion
 * order, which is what makes the order fixed. The writer for Java is
 * ObjectMapper.writeValueAsString with no pretty printer, over a JsonFactory that carries
 * LowercaseControlEscapes, so the output meets the one escape rule of the eight writers: only the quote,
 * the backslash and the C0 controls are escaped (the five short forms as themselves, every other control
 * as a backslash, u and four LOWERCASE hex digits; Jackson's default writes them uppercase, and is
 * therefore not the rule), and everything else is raw: non-ASCII, a supplementary-plane character as its
 * four UTF-8 bytes, <, > and &, the no-break space, U+2028 and U+2029 (ESCAPE_NON_ASCII stays off). Every
 * escaped character's sequence is spelled by THIS class, so no Jackson default and no version switch (the
 * 2.17+ WRITE_HEX_UPPER_CASE) is consulted.
 */
final class TableSchemaJson {
  private static final ObjectMapper MAPPER =
      new ObjectMapper(new JsonFactoryBuilder().characterEscapes(new LowercaseControlEscapes()).build());

  private TableSchemaJson() {}

  /**
   * The escape table: ESCAPE_CUSTOM for exactly the three escaped classes, the quote, the backslash
   * and each of U+0000 to U+001F, and ESCAPE_NONE for every other ASCII code, so that this class, not
   * Jackson, writes every escape. Jackson's own standardAsciiEscapesForJSON() is NOT the base: in that
   * table the five short-form controls carry their letter codes and the quote and the backslash carry
   * ESCAPE_STANDARD, none of which is ESCAPE_CUSTOM; the table here is built from ESCAPE_NONE up.
   * getEscapeSequence(ch) returns the explicit SerializedString for a character inside the three classes
   * (the five short forms, the quote and the backslash as their two-character forms, else the
   * six-character lowercase-hex escape) and null for every other UTF-16 code unit, non-ASCII characters
   * and the two surrogate units of a supplementary-plane character included: Jackson calls this method
   * with a char value, never with a scalar above U+FFFF, so the emoji of the golden's name arrives as
   * 0xD83D then 0xDCE6, and both get null, which Jackson then writes raw as the one pair; the null is the
   * branch that keeps a reader from escaping a non-ASCII character against the one rule.
   */
  static final class LowercaseControlEscapes extends CharacterEscapes {
    private static final int[] TABLE = new int[128];

    static {
      java.util.Arrays.fill(TABLE, ESCAPE_NONE);
      for (int c = 0; c < 0x20; c++) {
        TABLE[c] = ESCAPE_CUSTOM;
      }
      TABLE['"'] = ESCAPE_CUSTOM;
      TABLE['\\'] = ESCAPE_CUSTOM;
    }

    @Override
    public int[] getEscapeCodesForAscii() {
      return TABLE.clone();
    }

    @Override
    public SerializableString getEscapeSequence(int ch) {
      // null unless ch is an ASCII code the table marks ESCAPE_CUSTOM: every code unit outside the three
      // classes, the no-break space, U+2028 and each surrogate unit of a supplementary-plane character
      // included (Jackson passes UTF-16 units, never a scalar above U+FFFF), is Jackson's to write raw.
      if (ch < 0 || ch >= TABLE.length || TABLE[ch] != ESCAPE_CUSTOM) {
        return null;
      }
      switch (ch) {
        case '"':
          return new SerializedString("\\\"");
        case '\\':
          return new SerializedString("\\\\");
        case '\b':
          return new SerializedString("\\b");
        case '\f':
          return new SerializedString("\\f");
        case '\n':
          return new SerializedString("\\n");
        case '\r':
          return new SerializedString("\\r");
        case '\t':
          return new SerializedString("\\t");
        default:
          // A backslash, the letter u and four hex digits, lowercase; the sequence is assembled from parts
          // so that no unicode escape text sits in this source for a tool to materialize.
          return new SerializedString(
              "\\" + "u00" + Character.forDigit((ch >> 4) & 0xF, 16) + Character.forDigit(ch & 0xF, 16));
      }
    }
  }

  static String write(TableSchema schema) {
    ObjectNode root = MAPPER.createObjectNode();
    root.put("name", schema.getName());
    ArrayNode columns = root.putArray("columns");
    for (ColumnSchema c : schema.getColumns()) {
      ObjectNode col = columns.addObject();
      col.put("name", c.getName());
      col.put("qsType", c.getQsType().name());
      col.put("nullable", !Boolean.FALSE.equals(c.getNullable())); // unset (null) means nullable
      if (c.getDescription() != null && !c.getDescription().isEmpty()) {
        col.put("description", c.getDescription());
      }
    }
    if (schema.getPrimaryKey() != null && !schema.getPrimaryKey().isEmpty()) {
      ArrayNode pk = root.putArray("primaryKey");
      schema.getPrimaryKey().forEach(pk::add);
    }
    if (schema.getProvenance() != null) {
      ObjectNode p = root.putObject("provenance");
      p.put("adapter", schema.getProvenance().getAdapter());
      p.put("source", schema.getProvenance().getSource());
    }
    try {
      // the named Jackson writer, no pretty printer, lowercase control escapes
      return MAPPER.writeValueAsString(root);
    } catch (JsonProcessingException e) {
      throw new IllegalStateException("TableSchema wire JSON could not be written", e);
    }
  }
}
