package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Temporal;
import jakarta.persistence.TemporalType;
import java.util.Date;

/**
 * Property access: the annotations sit on the getters, so the attribute's member is a method. A
 * java.util.Date stored as a SQL TIME is refused naming java.util.Date, the getter's return type.
 * Booted by its own test, never in the shared factory.
 */
@Entity
@Table(name = "getter_times")
public class GetterTime {
  private Long id;
  private Date startsAt;

  @Id
  @Column(name = "id")
  public Long getId() {
    return id;
  }

  public void setId(Long id) {
    this.id = id;
  }

  @Temporal(TemporalType.TIME)
  @Column(name = "starts_at")
  public Date getStartsAt() {
    return startsAt;
  }

  public void setStartsAt(Date startsAt) {
    this.startsAt = startsAt;
  }
}
