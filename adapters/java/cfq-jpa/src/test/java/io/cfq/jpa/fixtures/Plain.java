package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Convert;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Conversion switched off: armed on the member, quiet through a class-level @Convert. Neither is a
 * converted attribute, so both map by their Java type (BOOLEAN) with no override.
 */
@Entity
@Table(name = "plains")
@Convert(attributeName = "quiet", disableConversion = true)
public class Plain {
  @Id
  @Column(name = "id")
  private Long id;

  @Convert(disableConversion = true)
  @Column(name = "armed")
  private Boolean armed;

  @Column(name = "quiet")
  private Boolean quiet;
}
