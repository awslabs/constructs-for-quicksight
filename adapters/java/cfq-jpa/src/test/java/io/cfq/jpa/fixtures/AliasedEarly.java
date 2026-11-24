package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Aliased with the names turned around: the writable status attribute sorts BEFORE its read-only enum
 * alias by property name, so a reader that lets the last property visited win would describe the status
 * column as the alias (INTEGER). The writable mapping owns the column on both paths whatever the order.
 * Booted by its own tests, never in the shared factory.
 */
@Entity
@Table(name = "aliased_early")
public class AliasedEarly {
  public enum Status {
    NEW,
    DONE
  }

  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "status")
  private String aStatus;

  @Column(name = "status", insertable = false, updatable = false)
  private Status status;
}
