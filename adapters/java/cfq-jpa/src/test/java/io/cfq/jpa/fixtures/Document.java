package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.Map;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

/**
 * Two attributes the ORM itself types as JSON (a Map and a String, both with the JSON JDBC type code) and
 * one String whose JSON is only columnDefinition text. The first two map to JSON, the third stays STRING.
 */
@Entity
@Table(name = "documents")
public class Document {
  @Id
  @Column(name = "id")
  private Long id;

  @JdbcTypeCode(SqlTypes.JSON)
  @Column(name = "payload")
  private Map<String, String> payload;

  @JdbcTypeCode(SqlTypes.JSON)
  @Column(name = "raw")
  private String raw;

  @Column(name = "notes_text", columnDefinition = "jsonb")
  private String notesText;
}
