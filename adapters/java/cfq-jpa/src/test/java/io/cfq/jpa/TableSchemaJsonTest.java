// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import static org.junit.jupiter.api.Assertions.assertEquals;

import software.amazon.constructsforquicksight.core.ColumnSchema;
import software.amazon.constructsforquicksight.core.QsType;
import software.amazon.constructsforquicksight.core.TableSchema;
import software.amazon.constructsforquicksight.core.TableSchemaProvenance;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.List;
import org.junit.jupiter.api.Test;

class TableSchemaJsonTest {
  // The golden's status description, seven parts in order, built from code points: Lifecycle, the
  // no-break space U+00A0, state, the form feed U+000C, the control U+001F, the line separator U+2028,
  // ACTIVE,RETIRED. The writer must write the no-break space and the separator raw, the form feed as its
  // short form and the control as the lowercase escape; the expected escapes are assembled from two
  // halves below so that no unicode escape sits in this source. InventoryItem.STATUS_COMMENT spells the
  // same text as a compile-time constant.
  static final String DESCRIPTION =
      "Lifecycle" + Character.toString(0xA0) + "state" + Character.toString(0x0C) + Character.toString(0x1F)
          + Character.toString(0x2028) + "ACTIVE,RETIRED";
  static final String ESCAPED_US = "\\" + "u001f";
  static final String ESCAPED_FF = "\\" + "f";

  static ColumnSchema col(String name, QsType type, boolean nullable, String description) {
    ColumnSchema.Builder b = ColumnSchema.builder().name(name).qsType(type).nullable(nullable);
    if (description != null) {
      b.description(description);
    }
    return b.build();
  }

  @Test
  void handBuiltGoldenModelMatchesTheGoldenBytes() throws IOException {
    // The writer's bytes for the golden's model equal the golden file's bytes; the file is the compact
    // wire form with no trailing newline, and neither side is reformatted, so a newline an editor
    // appends to the file fails this test, by design. The same test exists in .NET and Go with the same
    // model. The description's control character, form feed, no-break space and line separator make
    // Jackson's default (uppercase hex), a six-character form feed, and an escaping writer all fail here.
    TableSchema s =
        TableSchema.builder()
            .name("inventory_items")
            .columns(
                List.of(
                    col("id", QsType.INTEGER, false, null),
                    col("Zone", QsType.STRING, false, null),
                    col("in_stock", QsType.BOOLEAN, false, null),
                    col("quantity_on_hand", QsType.INTEGER, false, null),
                    col("received_at", QsType.DATETIME, false, null),
                    col("sku", QsType.STRING, false, null),
                    col("status", QsType.STRING, false, DESCRIPTION),
                    col("unit_price", QsType.DECIMAL, false, null),
                    col("weight_kg", QsType.DECIMAL, true, null),
                    col("📦_count", QsType.INTEGER, true, null),
                    col("ﬁll_pct", QsType.DECIMAL, true, null)))
            .primaryKey(List.of("id"))
            .build();
    String golden = Files.readString(Paths.get("..", "..", "testdata", "expected", "inventory_item.json"));
    String written = TableSchemaJson.write(s);
    assertEquals(golden, written);
    assertEquals(written.indexOf("\\u"), written.lastIndexOf("\\u")); // the control is the only backslash-u
    assertEquals(true, written.contains(ESCAPED_US) && written.contains(Character.toString(0xA0)));
    assertEquals(true, written.contains(ESCAPED_FF) && !written.contains(Character.toString(0x0C)));
    assertEquals(true, written.contains(Character.toString(0x2028)));
  }

  @Test
  void getEscapeSequenceIsNullOutsideTheEscapedSet() {
    // The custom escapes answer for exactly the quote, the backslash and U+0000 to U+001F, and return
    // null for every other character, so Jackson writes those raw and nothing in this class can escape a
    // non-ASCII or a supplementary-plane character against the one rule.
    TableSchemaJson.LowercaseControlEscapes escapes = new TableSchemaJson.LowercaseControlEscapes();
    assertEquals("\\\"", escapes.getEscapeSequence('"').getValue());
    assertEquals("\\\\", escapes.getEscapeSequence('\\').getValue());
    assertEquals(ESCAPED_FF, escapes.getEscapeSequence(0x0C).getValue());
    assertEquals("\\n", escapes.getEscapeSequence('\n').getValue());
    assertEquals(ESCAPED_US, escapes.getEscapeSequence(0x1F).getValue());
    assertEquals("\\" + "u0001", escapes.getEscapeSequence(0x01).getValue());
    assertEquals(null, escapes.getEscapeSequence('a'));
    assertEquals(null, escapes.getEscapeSequence(0x7F));
    assertEquals(null, escapes.getEscapeSequence(0xA0));
    assertEquals(null, escapes.getEscapeSequence(0x2028));
    // The golden's emoji U+1F4E6 reaches getEscapeSequence as its two UTF-16 code units, the high surrogate
    // 0xD83D and the low surrogate 0xDCE6 (Jackson hands the method char values, never a scalar above U+FFFF),
    // and both must be null so the pair is written raw as the one character.
    assertEquals(null, escapes.getEscapeSequence(0xD83D));
    assertEquals(null, escapes.getEscapeSequence(0xDCE6));
    int[] table = escapes.getEscapeCodesForAscii();
    for (int c = 0; c < 0x20; c++) {
      assertEquals(com.fasterxml.jackson.core.io.CharacterEscapes.ESCAPE_CUSTOM, table[c]);
    }
    assertEquals(com.fasterxml.jackson.core.io.CharacterEscapes.ESCAPE_CUSTOM, table['"']);
    assertEquals(com.fasterxml.jackson.core.io.CharacterEscapes.ESCAPE_CUSTOM, table['\\']);
    assertEquals(com.fasterxml.jackson.core.io.CharacterEscapes.ESCAPE_NONE, table['a']);
    assertEquals(com.fasterxml.jackson.core.io.CharacterEscapes.ESCAPE_NONE, table[0x7F]);
  }

  @Test
  void controlCharactersUseShortFormsAndLowercaseHex() {
    // The one escape rule: the five short forms as themselves, every other C0 control as a backslash, u
    // and four LOWERCASE hex digits (Jackson's default would write 001F and 0001), and U+007F, the
    // no-break space U+00A0, U+2028 and U+2029 RAW. Every character is spelled by code point.
    String controls =
        "a\b\f\n\r\t" + Character.toString(0x01) + Character.toString(0x1F) + Character.toString(0x7F)
            + Character.toString(0xA0) + "z";
    TableSchema s =
        TableSchema.builder()
            .name("c")
            .columns(List.of(col("x", QsType.STRING, true, controls)))
            .build();
    String expected =
        "{\"name\":\"c\",\"columns\":[{\"name\":\"x\",\"qsType\":\"STRING\",\"nullable\":true,\"description\":\"a"
            + "\\b\\f\\n\\r\\t" + "\\" + "u0001" + ESCAPED_US + Character.toString(0x7F) + Character.toString(0xA0)
            + "z\"}]}";
    assertEquals(expected, TableSchemaJson.write(s));
  }

  @Test
  void lineAndParagraphSeparatorsAreWrittenRaw() {
    // A name holding U+2028 or U+2029 is a name like any other, and Jackson writes both raw. This is the
    // writer's own pin on a hand-built struct, beside the entity route of
    // CfqJpaMetamodelTest.lineOrParagraphSeparatorInAColumnNameIsWrittenRaw; the Go writer needs a
    // post-pass for the same bytes.
    String name = "a" + Character.toString(0x2028) + "b" + Character.toString(0x2029) + "c";
    TableSchema s =
        TableSchema.builder()
            .name("l")
            .columns(List.of(col(name, QsType.STRING, true, null)))
            .build();
    assertEquals(
        "{\"name\":\"l\",\"columns\":[{\"name\":\"" + name + "\",\"qsType\":\"STRING\",\"nullable\":true}]}",
        TableSchemaJson.write(s));
  }

  @Test
  void keyOrderAndOptionalKeysFollowTheWireForm() {
    TableSchema s =
        TableSchema.builder()
            .name("t")
            .columns(
                List.of(
                    ColumnSchema.builder().name("id").qsType(QsType.INTEGER).nullable(false).build(),
                    ColumnSchema.builder()
                        .name("note")
                        .qsType(QsType.STRING)
                        .nullable(true)
                        .description("free text")
                        .build()))
            .primaryKey(List.of("id"))
            .provenance(TableSchemaProvenance.builder().adapter("cfq-jpa").source("a.B").build())
            .build();
    assertEquals(
        "{\"name\":\"t\",\"columns\":[{\"name\":\"id\",\"qsType\":\"INTEGER\",\"nullable\":false},"
            + "{\"name\":\"note\",\"qsType\":\"STRING\",\"nullable\":true,\"description\":\"free text\"}],"
            + "\"primaryKey\":[\"id\"],\"provenance\":{\"adapter\":\"cfq-jpa\",\"source\":\"a.B\"}}",
        TableSchemaJson.write(s));
  }

  @Test
  void emptyPrimaryKeyAndAbsentProvenanceAreOmitted() {
    TableSchema s =
        TableSchema.builder()
            .name("v")
            .columns(List.of(ColumnSchema.builder().name("x").qsType(QsType.BOOLEAN).nullable(true).build()))
            .primaryKey(List.of())
            .build();
    assertEquals(
        "{\"name\":\"v\",\"columns\":[{\"name\":\"x\",\"qsType\":\"BOOLEAN\",\"nullable\":true}]}",
        TableSchemaJson.write(s));
  }

  @Test
  void unsetNullableIsWrittenAsTrue() {
    // The wire form: nullable is always written, and unset means nullable. A struct built without
    // nullable (getNullable() returns null) is written as true, never as false and never omitted.
    TableSchema s =
        TableSchema.builder()
            .name("u")
            .columns(List.of(ColumnSchema.builder().name("x").qsType(QsType.STRING).build()))
            .build();
    assertEquals(
        "{\"name\":\"u\",\"columns\":[{\"name\":\"x\",\"qsType\":\"STRING\",\"nullable\":true}]}",
        TableSchemaJson.write(s));
  }

  @Test
  void nonAsciiAndHtmlCharactersAreWrittenRaw() {
    // Byte-for-byte compatibility on the wire holds only if every writer emits the golden's non-ASCII
    // names as raw UTF-8 and leaves <, > and & alone. Jackson does both by default; the .NET writer (the
    // hand-written encoder) and the Go writer (SetEscapeHTML(false)) are configured to match, and each
    // has this same test with the same expected bytes.
    TableSchema s =
        TableSchema.builder()
            .name("inventory_items")
            .columns(
                List.of(
                    ColumnSchema.builder().name("📦_count").qsType(QsType.INTEGER).nullable(true).build(),
                    ColumnSchema.builder().name("ﬁll_pct").qsType(QsType.DECIMAL).nullable(true).build(),
                    ColumnSchema.builder().name("a<b&c").qsType(QsType.STRING).nullable(true).build()))
            .build();
    assertEquals(
        "{\"name\":\"inventory_items\",\"columns\":["
            + "{\"name\":\"📦_count\",\"qsType\":\"INTEGER\",\"nullable\":true},"
            + "{\"name\":\"ﬁll_pct\",\"qsType\":\"DECIMAL\",\"nullable\":true},"
            + "{\"name\":\"a<b&c\",\"qsType\":\"STRING\",\"nullable\":true}]}",
        TableSchemaJson.write(s));
  }
}
