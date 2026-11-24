package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;

/** An entity two levels below the root, with a mapped superclass between; it has no @Table of its own. */
@Entity
public class TierC extends TierB {
  @Column(name = "c_value")
  private String cValue;
}
