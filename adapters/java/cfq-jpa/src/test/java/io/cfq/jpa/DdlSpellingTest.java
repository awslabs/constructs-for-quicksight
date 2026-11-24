// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import static org.junit.jupiter.api.Assertions.assertEquals;

import io.cfq.jpa.CfqJpa.DdlFamily;
import java.util.List;
import org.junit.jupiter.api.Test;

class DdlSpellingTest {
  @Test
  void stripsArgumentListsLowercasesAndCutsAtTheFirstStopWord() {
    // ddlWords is the normalizer the family rule reads: every (...) group removed wherever it appears, lowercase,
    // whitespace collapsed, the word list cut at the first stop word (a constraint, a default, a generated clause).
    assertEquals(List.of("time"), CfqJpa.ddlWords("time(6)"));
    assertEquals(List.of("time", "with", "time", "zone"), CfqJpa.ddlWords("time(6) with time zone"));
    assertEquals(List.of("time", "without", "time", "zone"), CfqJpa.ddlWords("  Time   Without  Time Zone "));
    assertEquals(List.of("bigint", "unsigned"), CfqJpa.ddlWords("BIGINT UNSIGNED NOT NULL"));
    assertEquals(List.of("bigint", "unsigned"), CfqJpa.ddlWords("bigint(20) unsigned CONSTRAINT pk PRIMARY KEY"));
    assertEquals(List.of("bigint", "unsigned", "zerofill"), CfqJpa.ddlWords("BIGINT UNSIGNED ZEROFILL"));
    assertEquals(List.of("numeric"), CfqJpa.ddlWords("numeric(10, 2)"));
    assertEquals(List.of("int"), CfqJpa.ddlWords("int CHECK (x IN (1, 2))"));
    assertEquals(List.of(), CfqJpa.ddlWords(null));
    assertEquals(List.of(), CfqJpa.ddlWords(""));
    assertEquals(List.of(), CfqJpa.ddlWords("   "));
  }

  @Test
  void anchorsOnTheFirstWordAndReadsTheCommonSpellings() {
    // Three spellings a whole-text match admitted into INTEGER or DATETIME; matched by the first word with
    // the argument list stripped and the trailing constraint cut.
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("BIGINT UNSIGNED NOT NULL"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("bigint(20) unsigned"));
    assertEquals(DdlFamily.TIME_OF_DAY, CfqJpa.ddlFamily("time(6) with time zone"));
    // The plain spellings, in every case, and the whole-word rule: timestamp is not time, uuid_text is not uuid.
    assertEquals(DdlFamily.TIME_OF_DAY, CfqJpa.ddlFamily("time(6)"));
    assertEquals(DdlFamily.TIME_OF_DAY, CfqJpa.ddlFamily("TIME"));
    assertEquals(DdlFamily.TIME_OF_DAY, CfqJpa.ddlFamily("timetz"));
    assertEquals(DdlFamily.TIME_OF_DAY, CfqJpa.ddlFamily("time without time zone"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("BIGINT UNSIGNED"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("bigint  unsigned"));
    assertEquals(DdlFamily.UUID, CfqJpa.ddlFamily("UUID"));
    assertEquals(DdlFamily.UUID, CfqJpa.ddlFamily("uuid"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("timestamp(6)"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("uuid_text"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("numeric(10, 2)"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("jsonb"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily(null));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily(""));
  }

  @Test
  void firstWordDecidesWhereAWholeSequenceMatchFailedOpen() {
    // A whole-sequence match mapped the first by luck of the word test and let the other two FAIL OPEN into
    // INTEGER; the first word decides, with unsigned or zerofill anywhere before the first stop word
    // (zerofill counts as unsigned on every path).
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("TIMESTAMP WITH TIME ZONE"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("BIGINT UNSIGNED ZEROFILL"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("bigint(20) unsigned CONSTRAINT pk PRIMARY KEY"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("BIGINT ZEROFILL"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("bigint NOT NULL unsigned")); // unsigned after the stop word is not read
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("bigint")); // a signed BIGINT is no family: the Java type decides
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("int unsigned")); // unsigned on a 32-bit type changes nothing
  }

  @Test
  void serialIsItsOwnFamilyJudgedByTheDialectHint() {
    // A first word serial is the SERIAL family whatever follows and in either case, and the CALLER judges it by
    // its dialect hint (MySQL's SERIAL is an alias of BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE and refuses;
    // under PostgreSQL or another allowlisted dialect the word is NO family and the language type decides; with no
    // hint, the Java paths' case, or a hint outside the closed allowlist, it is refused). A word is matched whole,
    // so serial_number is no family, and bigserial is a different word the rule does not name (a signed
    // 64-bit type; the Java type decides).
    assertEquals(DdlFamily.SERIAL, CfqJpa.ddlFamily("SERIAL"));
    assertEquals(DdlFamily.SERIAL, CfqJpa.ddlFamily("serial"));
    assertEquals(DdlFamily.SERIAL, CfqJpa.ddlFamily("serial NOT NULL AUTO_INCREMENT UNIQUE"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("serial_number"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("bigserial"));
  }

  @Test
  void int8AndInt64AreTheAdaptersOwnSixtyFourBitFirstWords() {
    // The unsigned family's first word is bigint or one of the adapter's own 64-bit spellings,
    // int8 and int64; with unsigned or zerofill before the first stop word each is UNSIGNED_64, and alone
    // each is no family (a signed 64-bit type; the Java type decides).
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("INT8 UNSIGNED"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("int64 unsigned"));
    assertEquals(DdlFamily.UNSIGNED_64, CfqJpa.ddlFamily("int8 ZEROFILL"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("int8"));
    assertEquals(DdlFamily.NONE, CfqJpa.ddlFamily("int64 NOT NULL"));
  }
}
