// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import software.amazon.constructsforquicksight.core.QsType;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZonedDateTime;
import java.util.Date;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class JavaTypeMapTest {
  enum Color { GREEN, BLUE }

  @Test
  void integersMapToInteger() {
    // Every integer narrower than 64 bits maps to INTEGER, Byte included (a signed 8-bit value
    // fits); only BigInteger is refused.
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(Integer.class));
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(int.class));
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(Long.class));
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(long.class));
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(Short.class));
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(short.class));
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(Byte.class));
    assertEquals(Optional.of(QsType.INTEGER), JavaTypeMap.map(byte.class));
  }

  @Test
  void decimalsMapToDecimal() {
    assertEquals(Optional.of(QsType.DECIMAL), JavaTypeMap.map(BigDecimal.class));
    assertEquals(Optional.of(QsType.DECIMAL), JavaTypeMap.map(Double.class));
    assertEquals(Optional.of(QsType.DECIMAL), JavaTypeMap.map(double.class));
    assertEquals(Optional.of(QsType.DECIMAL), JavaTypeMap.map(Float.class));
    assertEquals(Optional.of(QsType.DECIMAL), JavaTypeMap.map(float.class));
  }

  @Test
  void stringAndEnumMapToString() {
    assertEquals(Optional.of(QsType.STRING), JavaTypeMap.map(String.class));
    assertEquals(Optional.of(QsType.STRING), JavaTypeMap.map(Color.class));
  }

  @Test
  void uuidMapsToString() {
    // The one documented exception to "no adapter guesses STRING".
    assertEquals(Optional.of(QsType.STRING), JavaTypeMap.map(UUID.class));
  }

  @Test
  void booleanMapsToBoolean() {
    assertEquals(Optional.of(QsType.BOOLEAN), JavaTypeMap.map(Boolean.class));
    assertEquals(Optional.of(QsType.BOOLEAN), JavaTypeMap.map(boolean.class));
  }

  @Test
  void temporalTypesMapToDatetime() {
    // The DATETIME set is listed explicitly: the eight types that denote an instant or a date. A
    // `java.time.*` prefix test would also admit Duration (an interval, which is refused),
    // LocalTime and OffsetTime (time-of-day storage types, refused until a measurement shows how
    // QuickSight ingests one; the .NET adapter refuses TimeOnly for the same reason), ZoneId,
    // ZoneOffset and Year.
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(Instant.class));
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(LocalDate.class));
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(LocalDateTime.class));
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(OffsetDateTime.class));
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(ZonedDateTime.class));
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(Date.class));
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(java.sql.Date.class));
    assertEquals(Optional.of(QsType.DATETIME), JavaTypeMap.map(Timestamp.class));
  }

  @Test
  void unmappedTypesAreEmpty() {
    assertTrue(JavaTypeMap.map(byte[].class).isEmpty());
    assertTrue(JavaTypeMap.map(BigInteger.class).isEmpty());
    assertTrue(JavaTypeMap.map(Character.class).isEmpty());
    assertTrue(JavaTypeMap.map(char.class).isEmpty());
    assertTrue(JavaTypeMap.map(Duration.class).isEmpty()); // an interval: refused
    assertTrue(JavaTypeMap.map(LocalTime.class).isEmpty()); // time of day: refused until a measurement
    assertTrue(JavaTypeMap.map(java.time.OffsetTime.class).isEmpty()); // time of day with an offset, the same rule
    assertTrue(JavaTypeMap.map(java.sql.Time.class).isEmpty()); // a Date subclass, still time of day
    assertTrue(JavaTypeMap.map(Object.class).isEmpty());
  }

  @Test
  void refusalMessageNamesTableColumnAndSourceType() {
    UnmappedColumnTypeException e =
        new UnmappedColumnTypeException("attachments", "content", "byte[]");
    assertEquals(
        "unmapped column type: table \"attachments\", column \"content\", source type \"byte[]\"",
        e.getMessage());
    assertEquals("attachments", e.getTable());
    assertEquals("content", e.getColumn());
    assertEquals("byte[]", e.getSourceType());
  }
}
