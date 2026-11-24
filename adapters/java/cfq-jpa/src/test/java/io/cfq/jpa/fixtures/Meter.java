package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * reading is a Long the type table maps, declared with the DDL spelling BIGINT UNSIGNED: an unsigned 64-bit
 * storage type that overflows QuickSight's signed 64-bit INTEGER, so both paths refuse it with the DDL
 * text as the source type (matched by the anchored word-prefix rule: first word bigint, unsigned anywhere
 * before the first stop word). total is a Long with no columnDefinition and maps to INTEGER.
 */
@Entity
@Table(name = "meters")
public class Meter {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "reading", nullable = false, columnDefinition = "BIGINT UNSIGNED")
  private Long reading;

  @Column(name = "total", nullable = false)
  private Long total;
}
