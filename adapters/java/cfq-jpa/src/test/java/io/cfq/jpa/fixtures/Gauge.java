package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Convert;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.type.YesNoConverter;

/**
 * armed is a Boolean converted through a CLASS-LEVEL @Convert(attributeName = "armed"), which the
 * metamodel path reads on the entity class and refuses like a member @Convert. level is a Short converted
 * through the auto-applied ShortAsStringConverter, which nothing on the attribute or the class announces:
 * the metamodel path maps it INTEGER (its Java type) where the database holds a VARCHAR, the documented
 * limit of that path; the Hibernate path reads the storage type and gives STRING.
 */
@Entity
@Table(name = "gauges")
@Convert(attributeName = "armed", converter = YesNoConverter.class)
public class Gauge {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "armed", nullable = false)
  private Boolean armed;

  @Column(name = "level")
  private Short level;
}
