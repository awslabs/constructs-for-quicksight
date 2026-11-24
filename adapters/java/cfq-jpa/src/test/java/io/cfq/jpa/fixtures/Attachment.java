package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Embedded;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.UUID;

/**
 * content is refused, dimensions is refused by the metamodel path and flattened by the Hibernate
 * path, and external_ref is the UUID exception that maps to STRING. The refused column's field is
 * rawContent and its column is content, so the refusal and the overrides key are proven to be the
 * STORAGE name, never the attribute name.
 */
@Entity
@Table(name = "attachments")
public class Attachment {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "content", nullable = false)
  private byte[] rawContent;

  @Column(name = "external_ref")
  private UUID externalRef;

  @Embedded private Dimensions dimensions;
}
