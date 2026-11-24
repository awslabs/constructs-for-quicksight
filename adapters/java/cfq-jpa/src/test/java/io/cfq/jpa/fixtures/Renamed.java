package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeOverride;
import jakarta.persistence.AttributeOverrides;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

/**
 * A root entity that renames two columns its mapped superclass declares, with a class-level
 * {@code @AttributeOverrides}: the database has note_id and made_at where {@link Stamped} says id and
 * created_at. The overriding {@code @Column} replaces the superclass member's column whole, so made_at is
 * nullable (the default of the override's column) where created_at was not.
 */
@Entity
@Table(name = "renamed")
@AttributeOverrides({
  @AttributeOverride(name = "id", column = @Column(name = "note_id")),
  @AttributeOverride(name = "createdAt", column = @Column(name = "made_at"))
})
public class Renamed extends Stamped {
  @Column(name = "body")
  private String body;
}
