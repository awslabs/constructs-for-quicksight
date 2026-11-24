package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.SecondaryTable;
import jakarta.persistence.Table;

/**
 * bio lives in the secondary table profile_details: it is not a column of profiles, so both paths refuse
 * it naming that table (the metamodel path from @Column(table), the Hibernate path from the boot
 * Value.getTable() differing from PersistentClass.getTable()).
 */
@Entity
@Table(name = "profiles")
@SecondaryTable(name = "profile_details")
public class Profile {
  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "handle", nullable = false)
  private String handle;

  @Column(name = "bio", table = "profile_details")
  private String bio;
}
