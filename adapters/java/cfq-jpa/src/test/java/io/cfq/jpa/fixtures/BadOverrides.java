package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeOverride;
import jakarta.persistence.AttributeOverrides;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

/**
 * Class-level overrides that are unusual but that Hibernate boots and maps. The override of id names an
 * inherited attribute. The override of body names an attribute this class declares itself, and it wins over
 * the member's own {@code @Column}. The override of "nope" names nothing, and Hibernate ignores it.
 */
@Entity
@Table(name = "bad_overrides")
@AttributeOverrides({
  @AttributeOverride(name = "id", column = @Column(name = "ok_id")),
  @AttributeOverride(name = "nope", column = @Column(name = "x")),
  @AttributeOverride(name = "body", column = @Column(name = "y"))
})
public class BadOverrides extends Stamped {
  @Column(name = "body")
  private String body;
}
