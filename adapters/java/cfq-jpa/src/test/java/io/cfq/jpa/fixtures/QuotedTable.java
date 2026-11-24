package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** Hibernate stores this table as quoted_items; the annotation text keeps the backticks. */
@Entity
@Table(name = "`quoted_items`")
public class QuotedTable {
  @Id
  @Column(name = "id")
  private Long id;
}
