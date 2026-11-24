package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Inheritance;
import jakarta.persistence.InheritanceType;
import jakarta.persistence.Table;

/**
 * Carries @Inheritance but has no subclass, so its table holds exactly its own columns and both paths map
 * it: the root check looks for subclasses, not for the annotation.
 */
@Entity
@Table(name = "solos")
@Inheritance(strategy = InheritanceType.SINGLE_TABLE)
public class Solo {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "label")
  private String label;
}
