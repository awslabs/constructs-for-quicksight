package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeOverride;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

/**
 * Overrides a column of the element collection it inherits from {@link Collected}. A collection is not a
 * column of this table, so the override reaches no column here and the entity maps its own columns only.
 */
@Entity
@Table(name = "shelves")
@AttributeOverride(name = "addresses.city", column = @Column(name = "shelf_city"))
public class Shelf extends Collected {
  @Column(name = "body")
  private String body;
}
