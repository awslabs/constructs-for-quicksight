package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeOverride;
import jakarta.persistence.AttributeOverrides;
import jakarta.persistence.Column;
import jakarta.persistence.MappedSuperclass;

/**
 * A mapped superclass between {@link Stamped} and {@link Leaf} that renames both of Stamped's columns.
 * Leaf renames id again, and the nearer class wins, so only created_at keeps this class's name.
 */
@MappedSuperclass
@AttributeOverrides({
  @AttributeOverride(name = "id", column = @Column(name = "mid_id")),
  @AttributeOverride(name = "createdAt", column = @Column(name = "mid_created"))
})
public class Layered extends Stamped {}
