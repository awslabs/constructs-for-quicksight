package io.cfq.jpa.fixtures;

import jakarta.persistence.Basic;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Nullability that does not come from @Column(nullable), whose default is true: a @Basic(optional = false)
 * attribute and a primitive with no @Column are NOT NULL in Hibernate's boot model, and the Hibernate path
 * reads that. A primitive WITH a @Column keeps the column's own nullability there (hits is nullable), and
 * note and boxed are nullable. Both paths produce the same JSON for this entity.
 */
@Entity
@Table(name = "counters")
public class Counter {
  @Id
  @Column(name = "id")
  private Long id;

  private long bare;

  @Column(name = "hits")
  private int hits;

  @Basic(optional = false)
  @Column(name = "label")
  private String label;

  @Column(name = "note")
  private String note;

  @Column(name = "boxed")
  private Integer boxed;

  // @Basic present, no @Column: Hibernate's rule for a primitive may differ from the metamodel's
  // isOptional(), so the cross-path equality row covers both spellings.
  @Basic private int basicBare;

  @Basic(fetch = FetchType.LAZY)
  private int basicLazy;
}
