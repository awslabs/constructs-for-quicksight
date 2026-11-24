package io.cfq.jpa.fixtures;

import jakarta.persistence.CollectionTable;
import jakarta.persistence.Column;
import jakarta.persistence.ElementCollection;
import jakarta.persistence.Id;
import jakarta.persistence.MappedSuperclass;
import java.util.List;

/** A mapped superclass that carries an element collection of embeddables. */
@MappedSuperclass
public class Collected {
  @Id
  @Column(name = "id")
  private Long id;

  @ElementCollection
  @CollectionTable(name = "collected_addresses")
  private List<Address> addresses;
}
