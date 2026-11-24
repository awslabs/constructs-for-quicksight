package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.LocalDateTime;
import java.time.LocalTime;

/**
 * Time-of-day storage types are refused until a measurement shows how QuickSight ingests a time-only
 * column declared DATETIME: endsAt by its Java type (LocalTime, which the type table has no entry for),
 * opensAt by the one DDL spelling read for this purpose, a columnDefinition whose type word is time, on a
 * Java type (LocalDateTime) the table would otherwise map. Both paths refuse both; the overrides map is
 * the remedy.
 */
@Entity
@Table(name = "clocks")
public class Clock {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "opens_at", columnDefinition = "time(6)")
  private LocalDateTime opensAt;

  @Column(name = "ends_at")
  private LocalTime endsAt;
}
