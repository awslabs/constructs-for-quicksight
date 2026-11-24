package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeConverter;
import jakarta.persistence.Converter;

/** Stores Ticket.Priority as a one-letter code: the column is a VARCHAR, the attribute an enum. */
@Converter
public class PriorityCodeConverter implements AttributeConverter<Ticket.Priority, String> {
  @Override
  public String convertToDatabaseColumn(Ticket.Priority p) {
    return p == null ? null : p.name().substring(0, 1);
  }

  @Override
  public Ticket.Priority convertToEntityAttribute(String code) {
    return code == null ? null : "L".equals(code) ? Ticket.Priority.LOW : Ticket.Priority.HIGH;
  }
}
