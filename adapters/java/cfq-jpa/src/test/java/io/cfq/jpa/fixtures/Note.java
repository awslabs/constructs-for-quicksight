package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

/** A root entity whose key and one column come from a mapped superclass; it maps normally. */
@Entity
@Table(name = "notes")
public class Note extends Stamped {
  @Column(name = "body")
  private String body;
}
