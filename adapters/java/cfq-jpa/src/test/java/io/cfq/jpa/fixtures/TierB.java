package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.MappedSuperclass;

/** A mapped superclass between two entities of one hierarchy; see {@link TierA}. */
@MappedSuperclass
public class TierB extends TierA {
  @Column(name = "b_value")
  private String bValue;
}
