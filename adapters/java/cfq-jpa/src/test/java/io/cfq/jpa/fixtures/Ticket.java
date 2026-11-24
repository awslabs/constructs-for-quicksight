package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "tickets")
public class Ticket {
  public enum Priority {
    LOW,
    HIGH
  }

  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "priority", nullable = false)
  private Priority priority;

  @Column(name = "notes", columnDefinition = "jsonb")
  private String notes;

  // DDL text is ignored except four families: `uuid` marks the UUID exception and maps to STRING even on
  // a type the table would refuse; a time word, an unsigned 64-bit spelling and serial are refused.
  @Column(name = "ref", columnDefinition = "uuid")
  private byte[] ref;
}
