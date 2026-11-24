package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.Comment;

/**
 * Two pairs of read-only attributes, each pair on one column. The comments on the tag pair differ, so with an
 * overrides entry the column has no description; the comments on the kind pair are equal, so it keeps
 * theirs. Booted by its own tests, never in the shared factory.
 */
@Entity
@Table(name = "read_only_notes")
public class ReadOnlyNotes {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "tag", insertable = false, updatable = false)
  @Comment("first note")
  private String tagA;

  @Column(name = "tag", insertable = false, updatable = false)
  @Comment("second note")
  private String tagB;

  @Column(name = "kind", insertable = false, updatable = false)
  @Comment("shared note")
  private String kindA;

  @Column(name = "kind", insertable = false, updatable = false)
  @Comment("shared note")
  private String kindB;
}
