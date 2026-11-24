package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Convert;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.type.YesNoConverter;

/**
 * archived is a Boolean stored through Hibernate's YesNoConverter as a CHAR(1) 'Y'/'N' (JDBC Java type
 * Character), so typing by storage type REFUSES it (a 'Y'/'N' column is not a QuickSight BOOLEAN; the
 * caller overrides it to STRING). flagged is a Boolean stored through Hibernate's NumericBooleanConverter
 * (an AttributeConverter of Boolean to Integer) as an INTEGER 0/1, so typing by storage type gives
 * INTEGER. priority_code is an enum stored through PriorityCodeConverter as a VARCHAR (JDBC Java type
 * String), so typing by storage type gives STRING where the domain type, an enum with no @Enumerated,
 * would have said INTEGER. The metamodel path cannot see what a converter writes and refuses all three
 * unless an override names them.
 */
@Entity
@Table(name = "flags")
public class Flag {
  @Id
  @Column(name = "id")
  private Long id;

  @Convert(converter = YesNoConverter.class)
  @Column(name = "archived", nullable = false)
  private Boolean archived;

  @Convert(converter = org.hibernate.type.NumericBooleanConverter.class)
  @Column(name = "flagged", nullable = false)
  private Boolean flagged;

  @Convert(converter = PriorityCodeConverter.class)
  @Column(name = "priority_code")
  private Ticket.Priority priorityCode;
}
