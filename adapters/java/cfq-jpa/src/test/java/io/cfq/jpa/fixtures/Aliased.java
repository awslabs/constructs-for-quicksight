package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Two attributes map the key column and two map the status column, each pair with one read-only alias
 * (insertable and updatable false), which Hibernate allows. The writable mapping owns its column: id is
 * the key and never nullable, and the status column is the String the writable attribute holds, where the
 * read-only enum alias would say INTEGER. Booted by its own tests, never in the shared factory.
 */
@Entity
@Table(name = "aliased")
public class Aliased {
  public enum Status {
    NEW,
    DONE
  }

  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "id", insertable = false, updatable = false)
  private Long rawId;

  @Column(name = "status")
  private String statusRaw;

  @Column(name = "status", insertable = false, updatable = false)
  private Status status;
}
