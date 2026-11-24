package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Embedded;
import jakarta.persistence.Id;
import jakarta.persistence.MappedSuperclass;

/** A mapped superclass that carries an embedded {@link Address}. */
@MappedSuperclass
public class Located {
  @Id
  @Column(name = "id")
  private Long id;

  @Embedded private Address address;
}
