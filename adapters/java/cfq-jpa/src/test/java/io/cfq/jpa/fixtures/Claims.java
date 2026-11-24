package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;

/**
 * Not an entity and never booted: Hibernate rejects two writable mappings of one column when a
 * SessionFactory is built, and the metamodel path needs a factory, so the test hands these members to the
 * owner pick directly, through stand-in attributes that read the annotations the same way the metamodel
 * does. (The Hibernate path never builds a factory; TwoWritable reaches its refusal.)
 */
public class Claims {
  @Column(name = "status")
  private String writableA;

  @Column(name = "status")
  private String writableB;

  @Column(name = "status", insertable = false, updatable = false)
  private String readOnlyA;

  @Column(name = "status", insertable = false, updatable = false)
  private String readOnlyB;

  @Column(name = "status", insertable = true, updatable = false)
  private String insertOnly;

  @Column(name = "status", insertable = false, updatable = true)
  private String updateOnly;
}
