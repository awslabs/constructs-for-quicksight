package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * A leading backtick with no closing one is not a quoted name: the delimiters have to match, so the
 * column is stored with the backtick in it and an override is keyed by that stored text. Booted by its own
 * tests, never in the shared factory.
 */
@Entity
@Table(name = "lone_ticks")
public class LoneTick {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "`odd")
  private String odd;
}
