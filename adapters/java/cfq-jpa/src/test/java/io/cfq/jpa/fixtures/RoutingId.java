package io.cfq.jpa.fixtures;

import java.io.Serializable;
import java.util.Objects;

/** The @IdClass of Routing: field names alpha and beta, declared in that order. */
public class RoutingId implements Serializable {
  private Long alpha;
  private Long beta;

  public RoutingId() {}

  @Override
  public boolean equals(Object o) {
    return o instanceof RoutingId r && Objects.equals(alpha, r.alpha) && Objects.equals(beta, r.beta);
  }

  @Override
  public int hashCode() {
    return Objects.hash(alpha, beta);
  }
}
