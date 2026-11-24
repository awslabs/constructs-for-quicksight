package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** Hibernate stores the second column as Order, with the brackets stripped; the annotation text keeps them. */
@Entity
@Table(name = "quoted_columns")
public class QuotedColumn {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "[Order]")
  private String ordering;
}
