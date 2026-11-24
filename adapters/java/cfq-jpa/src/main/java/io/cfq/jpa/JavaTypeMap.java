// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import software.amazon.constructsforquicksight.core.QsType;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZonedDateTime;
import java.util.Date;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Java type to QuickSight input column type. Every entry is deliberate; a type outside the table
 * returns empty and the caller refuses the column. The callers hand this table the STORAGE type: the
 * metamodel path the attribute's Java type (it refuses converted attributes it cannot see through),
 * the Hibernate path the JDBC Java type of the resolved mapping. Since Hibernate 6.2 an enum attribute
 * has no converter in that mapping and its JDBC Java type falls back to the enum class itself, so the
 * Hibernate path decides an enum from the resolved JdbcType (isInteger() gives INTEGER, isString()
 * gives STRING) BEFORE it consults this table; an ordinal enum would otherwise read STRING here. The
 * enum arm below is for the metamodel path's string-stored enums only, and an enum through an
 * AttributeConverter arrives as what the converter writes (String, Integer). UUID is the one
 * documented exception to "no adapter guesses STRING": its canonical text form is unambiguous. The
 * DATETIME set is listed, not inferred from the java.time package: Duration (an interval), LocalTime
 * and OffsetTime (time-of-day storage types, refused until a measurement shows how QuickSight ingests
 * one; java.sql.Time is the same case), ZoneId, ZoneOffset and Year live in that package and have no
 * QuickSight type. Byte maps to INTEGER (every integer narrower than 64 bits does); BigInteger is
 * refused.
 */
final class JavaTypeMap {
  private static final Set<Class<?>> DATETIME =
      Set.of(
          Instant.class,
          LocalDate.class,
          LocalDateTime.class,
          OffsetDateTime.class,
          ZonedDateTime.class,
          Date.class,
          java.sql.Date.class,
          Timestamp.class);

  private JavaTypeMap() {}

  static Optional<QsType> map(Class<?> javaType) {
    Class<?> t = box(javaType);
    if (t == Integer.class || t == Long.class || t == Short.class || t == Byte.class) {
      return Optional.of(QsType.INTEGER);
    }
    if (t == BigDecimal.class || t == Double.class || t == Float.class) {
      return Optional.of(QsType.DECIMAL);
    }
    if (t == String.class || t == UUID.class || t.isEnum()) {
      return Optional.of(QsType.STRING);
    }
    if (t == Boolean.class) {
      return Optional.of(QsType.BOOLEAN);
    }
    if (DATETIME.contains(t)) { // exact types only: java.sql.Time is a Date subclass and is refused
      return Optional.of(QsType.DATETIME);
    }
    return Optional.empty();
  }

  private static Class<?> box(Class<?> c) {
    if (!c.isPrimitive()) {
      return c;
    }
    if (c == int.class) {
      return Integer.class;
    }
    if (c == long.class) {
      return Long.class;
    }
    if (c == short.class) {
      return Short.class;
    }
    if (c == byte.class) {
      return Byte.class;
    }
    if (c == double.class) {
      return Double.class;
    }
    if (c == float.class) {
      return Float.class;
    }
    if (c == boolean.class) {
      return Boolean.class;
    }
    return c;
  }
}
