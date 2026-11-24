package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Inheritance;
import jakarta.persistence.InheritanceType;
import jakarta.persistence.Table;

/**
 * The root of an entity hierarchy with a mapped superclass in the middle: TierA is an entity, TierB a
 * mapped superclass that extends it, TierC an entity that extends TierB. Hibernate sets TierB as the
 * supertype of TierC, so the walk to the root has to pass through a type that is not an entity. Booted by
 * its own tests, never in the shared factory.
 */
@Entity
@Table(name = "tiers")
@Inheritance(strategy = InheritanceType.SINGLE_TABLE)
public class TierA {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "a_value")
  private String aValue;
}
