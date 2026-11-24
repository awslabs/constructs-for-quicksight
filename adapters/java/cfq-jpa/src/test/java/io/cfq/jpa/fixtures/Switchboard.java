package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Convert;
import jakarta.persistence.Converts;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.type.YesNoConverter;

/**
 * Two converters declared in a @Converts container on the class: the metamodel path reads both members,
 * the second as well as the first, and refuses armed and lit until an override names them.
 */
@Entity
@Table(name = "switchboards")
@Converts({
  @Convert(attributeName = "armed", converter = YesNoConverter.class),
  @Convert(attributeName = "lit", converter = YesNoConverter.class)
})
public class Switchboard {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "armed")
  private Boolean armed;

  @Column(name = "lit")
  private Boolean lit;
}
