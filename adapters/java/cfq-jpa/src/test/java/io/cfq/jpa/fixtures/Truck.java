package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;

@Entity
public class Truck extends Vehicle {
  @Column(name = "payload_kg")
  private Integer payloadKg;
}
