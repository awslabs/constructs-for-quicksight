package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Two read-only attributes map the tag column and only one of them says NOT NULL. With an overrides entry
 * for tag the column maps, and it is nullable because the other attribute allows null. Booted by its own
 * tests, never in the shared factory.
 */
@Entity
@Table(name = "read_only_mixed")
public class ReadOnlyMixed {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "tag", insertable = false, updatable = false, nullable = false)
  private String tagA;

  @Column(name = "tag", insertable = false, updatable = false)
  private String tagB;
}
