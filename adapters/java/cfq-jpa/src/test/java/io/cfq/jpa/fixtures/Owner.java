package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** The target of {@link Parcel}'s association. */
@Entity
@Table(name = "owners")
public class Owner {
  @Id
  @Column(name = "id")
  private Long id;
}
