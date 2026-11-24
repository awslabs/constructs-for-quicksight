package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Two writable attributes on one column. Hibernate rejects this when a SessionFactory is built, not when
 * the boot metadata is, so the Hibernate path (which never builds a factory) reaches the owner refusal.
 * Never booted into a factory.
 */
@Entity
@Table(name = "two_writable")
public class TwoWritable {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "status")
  private String first;

  @Column(name = "status")
  private String second;
}
