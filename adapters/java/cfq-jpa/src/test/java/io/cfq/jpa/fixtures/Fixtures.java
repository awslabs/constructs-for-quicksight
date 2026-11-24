package io.cfq.jpa.fixtures;

import jakarta.persistence.metamodel.EntityType;
import org.hibernate.SessionFactory;
import org.hibernate.boot.Metadata;
import org.hibernate.boot.MetadataSources;
import org.hibernate.boot.registry.BootstrapServiceRegistry;
import org.hibernate.boot.registry.StandardServiceRegistry;
import org.hibernate.boot.registry.StandardServiceRegistryBuilder;
import org.hibernate.cfg.JdbcSettings;

/**
 * Builds Hibernate metadata and a SessionFactory from the fixture entities with no database: JDBC
 * metadata access is off and the dialect is named explicitly, so nothing is ever connected to. The
 * PostgreSQL dialect class ships in hibernate-core; no driver is on the classpath. With no connection
 * URL Hibernate logs HHH000181 (no connection provider, the application will supply connections), which
 * is expected here. The registry is built with disableAutoClose(): a test that builds and closes its own
 * SessionFactory on the shared registry would otherwise close the registry under every test that runs
 * after it. The tests build the SessionFactories (the metamodel path takes an EntityType, which only a
 * factory's metamodel hands out); the adapter itself never does. ENTITIES is the set of annotated classes
 * the shared factory boots, the auto-applied converter included; Sequence and Separated are left out on
 * purpose and are booted by their own tests, so a boot-time rejection of either fails one test and never
 * the shared setup every other test depends on.
 */
public final class Fixtures {
  private Fixtures() {}

  public static final Class<?>[] ENTITIES = {
    InventoryItem.class,
    Attachment.class,
    Vehicle.class,
    Truck.class,
    Ticket.class,
    Shipment.class,
    Flag.class,
    Audit.class,
    Clock.class,
    Meter.class,
    Gauge.class,
    ShortAsStringConverter.class,
    Profile.class
    // Sequence and Separated are booted by their own tests, never here.
  };

  /** The default naming strategy; a test that needs another builds its own registry with {@link #builder()}. */
  public static StandardServiceRegistry registry() {
    return builder().build();
  }

  public static StandardServiceRegistryBuilder builder() {
    return configure(new StandardServiceRegistryBuilder());
  }

  /** The same settings over a caller's bootstrap registry (a test that registers an Integrator uses this). */
  public static StandardServiceRegistryBuilder builder(BootstrapServiceRegistry bootstrap) {
    return configure(new StandardServiceRegistryBuilder(bootstrap));
  }

  private static StandardServiceRegistryBuilder configure(StandardServiceRegistryBuilder b) {
    return b.applySetting(JdbcSettings.DIALECT, "org.hibernate.dialect.PostgreSQLDialect")
        .applySetting(JdbcSettings.ALLOW_METADATA_ON_BOOT, "false")
        // Shared by every test class and by the SessionFactories the tests build and close: without this,
        // closing the last child SessionFactory closes the registry too.
        .disableAutoClose();
  }

  public static Metadata metadata(StandardServiceRegistry registry) {
    return metadata(registry, ENTITIES);
  }

  /** The per-test form: a Metadata over the named classes alone (Sequence, Separated, or any subset). */
  public static Metadata metadata(StandardServiceRegistry registry, Class<?>... classes) {
    return new MetadataSources(registry).addAnnotatedClasses(classes).buildMetadata();
  }

  public static SessionFactory sessionFactory(StandardServiceRegistry registry) {
    return metadata(registry).buildSessionFactory();
  }

  /** A SessionFactory over the named classes alone, for the tests whose fixture stays out of ENTITIES. */
  public static SessionFactory sessionFactory(StandardServiceRegistry registry, Class<?>... classes) {
    return metadata(registry, classes).buildSessionFactory();
  }

  public static <T> EntityType<T> entity(SessionFactory sf, Class<T> cls) {
    return sf.getMetamodel().entity(cls);
  }
}
