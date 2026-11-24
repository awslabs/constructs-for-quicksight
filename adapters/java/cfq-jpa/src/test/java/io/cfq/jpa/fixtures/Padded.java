package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * A column name with whitespace around it. Hibernate trims the text it reads from the annotation, so
 * " status " is stored as status. (A name that is only whitespace cannot be booted: Hibernate 6.6.4
 * fails in Identifier.toIdentifier on it, so that case is a unit row on the name helper, not a fixture.)
 * Booted by its own tests, never in the shared factory.
 */
@Entity
@Table(name = "padded")
public class Padded {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = " status ")
  private String state;
}
