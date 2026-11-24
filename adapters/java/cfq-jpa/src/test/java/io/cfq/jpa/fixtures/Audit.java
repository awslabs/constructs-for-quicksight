package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.Formula;

/**
 * doubled and tripled are @Formulas: read-only SQL expressions with no column of their own. Both paths
 * refuse them, and name doubled, the one that sorts first, whatever order the metamodel's Set hands the
 * attributes back in: refusals raised while names are collected are gathered and the canonical-first one
 * is thrown.
 */
@Entity
@Table(name = "audits")
public class Audit {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "total", nullable = false)
  private Integer total;

  @Formula("total * 2")
  private Integer doubled;

  @Formula("total * 3")
  private Integer tripled;
}
