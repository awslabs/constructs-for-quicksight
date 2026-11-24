package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;

/** Table orders in schema archive; SalesOrder is the same table name in schema sales. */
@Entity
@Table(name = "orders", schema = "archive")
public class ArchiveOrder {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "total")
  private BigDecimal total;
}
