package io.cfq.jpa.fixtures;

import jakarta.persistence.AttributeConverter;
import jakarta.persistence.Converter;

/**
 * Auto-applied to EVERY Short attribute of the persistence unit with no annotation on the attribute, so
 * the metamodel path cannot see it. No other fixture declares a Short, so nothing else is converted.
 */
@Converter(autoApply = true)
public class ShortAsStringConverter implements AttributeConverter<Short, String> {
  @Override
  public String convertToDatabaseColumn(Short value) {
    return value == null ? null : value.toString();
  }

  @Override
  public Short convertToEntityAttribute(String text) {
    return text == null ? null : Short.valueOf(text);
  }
}
