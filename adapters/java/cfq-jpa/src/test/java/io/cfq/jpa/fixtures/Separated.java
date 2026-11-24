package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * A column name holding U+2028 (the Unicode line separator) is a name like any other: the adapter emits it
 * and the writer writes it raw. @Column(name) takes a compile-time constant, and "a" + (char) 0x2028 + "b"
 * is one (JLS 15.29: a cast of an int literal to char and a string concatenation of constants), so the code
 * point is spelled by number here, never as a unicode escape. This entity is not in Fixtures.ENTITIES: its
 * one test boots it in its own factory, so a Hibernate rejection of the separator name at boot fails that
 * test alone.
 */
@Entity
@Table(name = "separated")
public class Separated {
  /** The storage name, with the separator between the two letters. */
  public static final String MARKER_COLUMN = "a" + (char) 0x2028 + "b";

  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = MARKER_COLUMN, nullable = false)
  private Integer marker;
}
