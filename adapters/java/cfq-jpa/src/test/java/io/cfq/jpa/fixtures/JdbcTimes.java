package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.LocalDateTime;
import java.util.Date;
import org.hibernate.annotations.JdbcType;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import org.hibernate.type.descriptor.jdbc.TimeJdbcType;

/**
 * A SQL TIME column reached by the JDBC type rather than by the Java type or a column definition: the
 * Java types are ones the type table maps (a date-time and a Date), the JDBC type is a time of day.
 * Booted by its own test, never in the shared factory.
 */
@Entity
@Table(name = "jdbc_times")
public class JdbcTimes {
  @Id
  @Column(name = "id")
  private Long id;

  @JdbcType(TimeJdbcType.class)
  @Column(name = "at_date")
  private Date atDate;

  @JdbcTypeCode(SqlTypes.TIME)
  @Column(name = "at_stamp")
  private LocalDateTime atStamp;
}
