package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Temporal;
import jakarta.persistence.TemporalType;
import java.util.Calendar;
import java.util.Date;

/**
 * A java.util.Date stored as a date or a timestamp maps to DATETIME. The same types stored as a SQL TIME
 * are the time-of-day storage type the adapters refuse, and the member annotation is where the
 * metamodel path can see it. Booted by its own tests, never in the shared factory.
 */
@Entity
@Table(name = "temporals")
public class Temporals {
  @Id
  @Column(name = "id")
  private Long id;

  @Temporal(TemporalType.DATE)
  @Column(name = "day_d")
  private Date day;

  @Temporal(TemporalType.TIMESTAMP)
  @Column(name = "moment_ts")
  private Date moment;

  @Temporal(TemporalType.TIME)
  @Column(name = "starts_at")
  private Date startsAt;

  @Temporal(TemporalType.TIME)
  @Column(name = "ends_at")
  private Calendar endsAt;
}
