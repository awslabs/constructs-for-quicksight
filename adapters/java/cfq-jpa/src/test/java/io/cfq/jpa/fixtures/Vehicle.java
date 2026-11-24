package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Inheritance;
import jakarta.persistence.InheritanceType;
import jakarta.persistence.Table;

@Entity
@Table(name = "vehicles")
@Inheritance(strategy = InheritanceType.SINGLE_TABLE)
public class Vehicle {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "make", nullable = false)
  private String make;
}
