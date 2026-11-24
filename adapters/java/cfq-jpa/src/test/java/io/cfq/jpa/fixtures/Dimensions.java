package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;

@Embeddable
public class Dimensions {
  @Column(name = "width_mm")
  private Integer widthMm;

  @Column(name = "height_mm")
  private Integer heightMm;
}
