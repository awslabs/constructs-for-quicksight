package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Two read-only attributes map the tag column and both say NOT NULL, so with an overrides entry the column
 * is NOT NULL. Booted by its own tests, never in the shared factory.
 */
@Entity
@Table(name = "read_only_strict")
public class ReadOnlyStrict {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "tag", insertable = false, updatable = false, nullable = false)
  private String tagA;

  @Column(name = "tag", insertable = false, updatable = false, nullable = false)
  private String tagB;
}
