package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Id;
import jakarta.persistence.MappedSuperclass;
import java.time.Instant;

/** A plain mapped superclass with no entity above it: its attributes belong to the entity below. */
@MappedSuperclass
public class Stamped {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "created_at", nullable = false)
  private Instant createdAt;
}
