package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

/** The metamodel path lists a to-one association as an attribute and refuses it; it is not one column. */
@Entity
@Table(name = "parcels")
public class Parcel {
  @Id
  @Column(name = "id")
  private Long id;

  @ManyToOne
  @JoinColumn(name = "owner_id")
  private Owner owner;
}
