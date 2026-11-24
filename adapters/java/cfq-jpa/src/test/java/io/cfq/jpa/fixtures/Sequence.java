package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * ticket is a Long the type table maps, declared with the DDL spelling SERIAL. The word means two types:
 * MySQL's and MariaDB's SERIAL is BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE, which overflows QuickSight's
 * signed 64-bit INTEGER, while PostgreSQL's serial is a signed 32-bit auto-increment that fits it. The
 * adapter rules judge the word by a caller-supplied dialect hint (normalized to a closed allowlist; under an
 * allowlisted non-MySQL hint the word is no family and the language type decides). The Java entry points
 * take no hint, because a JPA columnDefinition is dialect-less text (neither the metamodel nor the boot
 * Column carries a dialect), so both Java paths REFUSE it with the DDL text as the source type, the
 * fail-closed side, with the overrides map as the remedy. total is a Long with no columnDefinition and
 * maps to INTEGER. This entity is not in Fixtures.ENTITIES: the tests that read it boot it in their own
 * factory.
 */
@Entity
@Table(name = "sequences")
public class Sequence {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "ticket", nullable = false, columnDefinition = "SERIAL")
  private Long ticket;

  @Column(name = "total", nullable = false)
  private Long total;
}
