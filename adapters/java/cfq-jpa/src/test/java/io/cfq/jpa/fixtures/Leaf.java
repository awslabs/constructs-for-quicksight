package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeOverride;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

/**
 * An entity two mapped superclasses below the attributes it renames. Its own override of id is the nearest
 * and wins over {@link Layered}'s; created_at is renamed by Layered alone.
 */
@Entity
@Table(name = "leaves")
@AttributeOverride(name = "id", column = @Column(name = "leaf_id"))
public class Leaf extends Layered {
  @Column(name = "body")
  private String body;
}
