package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

/**
 * A composite @IdClass key whose declared order and attribute-name order are told apart from its
 * column-name order: alpha is stored in z_route and beta in a_leg, so declared order and attribute-name
 * order both read z_route, a_leg while a sort by column name reads a_leg, z_route. Booted only by its own
 * tests, never in Fixtures.ENTITIES.
 */
@Entity
@Table(name = "routings")
@IdClass(RoutingId.class)
public class Routing {
  @Id
  @Column(name = "z_route")
  private Long alpha;

  @Id
  @Column(name = "a_leg")
  private Long beta;

  @Column(name = "m_note")
  private String note;
}
