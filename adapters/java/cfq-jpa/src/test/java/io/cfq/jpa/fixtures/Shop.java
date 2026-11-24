package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeOverride;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

/**
 * Renames the city column of the embedded address it inherits. Hibernate honors the dotted name; the
 * metamodel path maps no embedded attribute, so it refuses the override by name.
 */
@Entity
@Table(name = "shops")
@AttributeOverride(name = "address.city", column = @Column(name = "shop_city"))
public class Shop extends Located {
  @Column(name = "body")
  private String body;
}
