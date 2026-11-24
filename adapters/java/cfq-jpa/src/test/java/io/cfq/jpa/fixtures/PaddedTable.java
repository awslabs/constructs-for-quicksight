package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * A table name with whitespace around it: Hibernate stores padded_table. Booted by its own tests, never
 * in the shared factory.
 */
@Entity
@Table(name = " padded_table ")
public class PaddedTable {
  @Id
  @Column(name = "id")
  private Long id;
}
