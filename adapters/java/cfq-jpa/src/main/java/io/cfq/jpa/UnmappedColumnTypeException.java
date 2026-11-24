// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

/**
 * Thrown when an attribute's type has no QuickSight counterpart. The adapter never maps such a column
 * to STRING on the caller's behalf; the caller supplies the type through the overrides map or removes
 * the column from the model it hands over.
 */
public final class UnmappedColumnTypeException extends RuntimeException {
  private final String table;
  private final String column;
  private final String sourceType;
  private final boolean entitySubclass;

  public UnmappedColumnTypeException(String table, String column, String sourceType) {
    this(table, column, sourceType, false);
  }

  private UnmappedColumnTypeException(
      String table, String column, String sourceType, boolean entitySubclass) {
    super(
        String.format(
            "unmapped column type: table \"%s\", column \"%s\", source type \"%s\"",
            table, column, sourceType));
    this.table = table;
    this.column = column;
    this.sourceType = sourceType;
    this.entitySubclass = entitySubclass;
  }

  /**
   * The metamodel path's refusal of an entity whose supertype is itself an entity: the source type
   * reads {@code entity subclass of <super>}, and the refusal carries a TYPED marker, so the factory
   * overloads that build tables from a whole model skip it by {@link #isEntitySubclass()} and never by
   * a message prefix.
   */
  static UnmappedColumnTypeException entitySubclass(String table, String entityName, String superName) {
    return new UnmappedColumnTypeException(table, entityName, "entity subclass of " + superName, true);
  }

  /** True for the one refusal {@link #entitySubclass} makes; package-private, a marker and not a message. */
  boolean isEntitySubclass() {
    return entitySubclass;
  }

  public String getTable() {
    return table;
  }

  public String getColumn() {
    return column;
  }

  public String getSourceType() {
    return sourceType;
  }
}
