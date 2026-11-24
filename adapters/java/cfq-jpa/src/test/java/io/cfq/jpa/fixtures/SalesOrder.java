package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;

/** Table orders in schema sales; ArchiveOrder is the same table name in schema archive. */
@Entity
@Table(name = "orders", schema = "sales")
public class SalesOrder {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "total")
  private BigDecimal total;
}
