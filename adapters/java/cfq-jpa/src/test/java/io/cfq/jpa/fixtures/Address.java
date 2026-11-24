package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;

/** An embeddable whose city column an entity renames through a dotted attribute override. */
@Embeddable
public class Address {
  @Column(name = "city")
  private String city;

  @Column(name = "zip")
  private String zip;
}
