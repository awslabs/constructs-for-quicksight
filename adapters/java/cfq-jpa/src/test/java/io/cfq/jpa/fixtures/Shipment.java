package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * parcelCount carries no @Column(name), so its storage name is whatever the PhysicalNamingStrategy
 * makes of the attribute name: parcelCount under Hibernate's default strategy, parcel_count under
 * CamelCaseToUnderscoresNamingStrategy. The Hibernate path follows the strategy (it reads the boot
 * Column names the binder resolved); the metamodel path emits the attribute name and documents the limit.
 */
@Entity
@Table(name = "shipments")
public class Shipment {
  @Id
  @Column(name = "id")
  private Long id;

  private Integer parcelCount;
}
