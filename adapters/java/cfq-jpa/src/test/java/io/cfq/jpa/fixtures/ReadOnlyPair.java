package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Two read-only attributes map one column and nothing writes it, which Hibernate allows. Neither can be
 * told apart from the other as the owner, so both paths refuse the column by naming both attributes (a
 * column with a single read-only attribute has no such choice and maps). Booted by its own tests, never
 * in the shared factory.
 */
@Entity
@Table(name = "read_only_pairs")
public class ReadOnlyPair {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "tag", insertable = false, updatable = false)
  private String tagA;

  @Column(name = "tag", insertable = false, updatable = false)
  private String tagB;
}
