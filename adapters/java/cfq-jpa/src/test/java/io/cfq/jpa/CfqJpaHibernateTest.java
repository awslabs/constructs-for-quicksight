// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import software.amazon.constructsforquicksight.core.ColumnSchema;
import software.amazon.constructsforquicksight.core.QsType;
import software.amazon.constructsforquicksight.core.TableSchema;
import io.cfq.jpa.fixtures.Aliased;
import io.cfq.jpa.fixtures.AliasedEarly;
import io.cfq.jpa.fixtures.Attachment;
import io.cfq.jpa.fixtures.Audit;
import io.cfq.jpa.fixtures.BadOverrides;
import io.cfq.jpa.fixtures.Clock;
import io.cfq.jpa.fixtures.Counter;
import io.cfq.jpa.fixtures.Fixtures;
import io.cfq.jpa.fixtures.Flag;
import io.cfq.jpa.fixtures.Gauge;
import io.cfq.jpa.fixtures.InventoryItem;
import io.cfq.jpa.fixtures.JdbcTimes;
import io.cfq.jpa.fixtures.Leaf;
import io.cfq.jpa.fixtures.Meter;
import io.cfq.jpa.fixtures.Padded;
import io.cfq.jpa.fixtures.PaddedTable;
import io.cfq.jpa.fixtures.Profile;
import io.cfq.jpa.fixtures.ReadOnlyMixed;
import io.cfq.jpa.fixtures.ReadOnlyNotes;
import io.cfq.jpa.fixtures.ReadOnlyPair;
import io.cfq.jpa.fixtures.ReadOnlyStrict;
import io.cfq.jpa.fixtures.Renamed;
import io.cfq.jpa.fixtures.Sequence;
import io.cfq.jpa.fixtures.Shelf;
import io.cfq.jpa.fixtures.Shipment;
import io.cfq.jpa.fixtures.Shop;
import io.cfq.jpa.fixtures.ShortAsStringConverter;
import io.cfq.jpa.fixtures.Temporals;
import io.cfq.jpa.fixtures.Ticket;
import io.cfq.jpa.fixtures.Truck;
import io.cfq.jpa.fixtures.TwoWritable;
import io.cfq.jpa.fixtures.Vehicle;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import org.hibernate.SessionFactory;
import org.hibernate.boot.Metadata;
import org.hibernate.boot.MetadataSources;
import org.hibernate.boot.model.naming.CamelCaseToUnderscoresNamingStrategy;
import org.hibernate.boot.registry.BootstrapServiceRegistry;
import org.hibernate.boot.registry.BootstrapServiceRegistryBuilder;
import org.hibernate.boot.registry.StandardServiceRegistry;
import org.hibernate.boot.registry.StandardServiceRegistryBuilder;
import org.hibernate.boot.spi.BootstrapContext;
import org.hibernate.cfg.AvailableSettings;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.hibernate.integrator.spi.Integrator;
import org.hibernate.service.spi.SessionFactoryServiceRegistry;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

class CfqJpaHibernateTest {
  static final Path GOLDEN = Paths.get("..", "..", "testdata", "expected", "inventory_item.json");
  static final ObjectMapper MAPPER = new ObjectMapper();
  static StandardServiceRegistry registry;

  @BeforeAll
  static void boot() {
    registry = Fixtures.registry();
  }

  @AfterAll
  static void shutdown() {
    StandardServiceRegistryBuilder.destroy(registry);
  }

  static Metadata metadataOf(Class<?>... entities) {
    return new MetadataSources(registry).addAnnotatedClasses(entities).buildMetadata();
  }

  static JsonNode withoutProvenance(String json) throws IOException {
    ObjectNode node = (ObjectNode) MAPPER.readTree(json);
    node.remove("provenance");
    return node;
  }

  static Map<String, ColumnSchema> byName(TableSchema s) {
    return s.getColumns().stream().collect(Collectors.toMap(ColumnSchema::getName, c -> c));
  }

  static List<String> names(TableSchema s) {
    return s.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.toList());
  }

  @Test
  void inventoryItemMatchesTheSharedGolden() throws IOException {
    List<TableSchema> schemas = CfqJpa.fromHibernateMetadata(metadataOf(InventoryItem.class));
    assertEquals(1, schemas.size());
    assertEquals(
        MAPPER.readTree(Files.readString(GOLDEN)), withoutProvenance(CfqJpa.toJson(schemas.get(0))));
  }

  @Test
  void bothPathsProduceIdenticalJson() {
    // Holds for a SINGLE-COLUMN key (InventoryItem's id), the shape this test measures: the metamodel
    // path sorts a composite key's columns by name (the metamodel exposes no key order), the Hibernate path keeps
    // getIdentifier().getColumns() order, so on a composite key the two paths may differ in primaryKey order by design.
    Metadata md = metadataOf(InventoryItem.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      String viaMetamodel = CfqJpa.toJson(CfqJpa.tableSchema(Fixtures.entity(sf, InventoryItem.class)));
      String viaHibernate = CfqJpa.toJson(CfqJpa.fromHibernateMetadata(md).get(0));
      assertEquals(viaMetamodel, viaHibernate);
    }
  }

  @Test
  void bothPathsAgreeOnAnOptionalFalseAttributeAndPrimitives() {
    // Counter spells no nullable = false: label is @Basic(optional = false) with a @Column and bare is a
    // primitive with none, and Hibernate's boot column says NOT NULL for both, while hits (a primitive WITH a
    // @Column) stays nullable there. The metamodel path has to say the same, where the @Column(nullable)
    // default of true used to win for label.
    Metadata md = metadataOf(Counter.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      String viaMetamodel = CfqJpa.toJson(CfqJpa.tableSchema(Fixtures.entity(sf, Counter.class)));
      String viaHibernate = CfqJpa.toJson(CfqJpa.fromHibernateMetadata(md).get(0));
      assertEquals(viaMetamodel, viaHibernate);
    }
  }

  @Test
  void byteArrayIsRefusedFirstInCanonicalOrder() {
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Attachment.class)));
    assertEquals(
        "unmapped column type: table \"attachments\", column \"content\", source type \"byte[]\"",
        e.getMessage());
  }

  @Test
  void embeddedIsFlattenedInHibernatePath() {
    List<TableSchema> schemas =
        CfqJpa.fromHibernateMetadata(
            metadataOf(Attachment.class),
            Map.of("attachments", Map.of("content", QsType.STRING)));
    TableSchema s = schemas.get(0);
    assertEquals(
        List.of("id", "content", "external_ref", "height_mm", "width_mm"),
        s.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.toList()));
    assertEquals(QsType.INTEGER, byName(s).get("height_mm").getQsType());
    assertEquals(Boolean.TRUE, byName(s).get("height_mm").getNullable());
    assertEquals(List.of("id"), s.getPrimaryKey());
  }

  @Test
  void uuidMapsToStringInHibernatePath() {
    // The documented exception: a UUID column is STRING with no override.
    TableSchema s =
        CfqJpa.fromHibernateMetadata(
                metadataOf(Attachment.class),
                Map.of("attachments", Map.of("content", QsType.STRING)))
            .get(0);
    assertEquals(QsType.STRING, byName(s).get("external_ref").getQsType());
    assertEquals(Boolean.TRUE, byName(s).get("external_ref").getNullable());
  }

  @Test
  void hierarchyIsRefusedInHibernatePath() {
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Vehicle.class, Truck.class)));
    assertEquals("vehicles", e.getTable());
    assertEquals("inheritance hierarchy", e.getSourceType());
  }

  @Test
  void ordinalEnumIsIntegerInHibernatePath() {
    // By storage type an un-annotated enum arrives as Integer, Short or Byte (INTEGER); columnDefinition
    // text is ignored (jsonb on a String is STRING) except the uuid spelling (a byte[] becomes STRING).
    TableSchema s = CfqJpa.fromHibernateMetadata(metadataOf(Ticket.class)).get(0);
    assertEquals(QsType.INTEGER, byName(s).get("priority").getQsType());
    assertEquals(QsType.STRING, byName(s).get("notes").getQsType());
    assertEquals(QsType.STRING, byName(s).get("ref").getQsType());
  }

  @Test
  void schemasAreSortedByTableName() {
    List<TableSchema> schemas =
        CfqJpa.fromHibernateMetadata(
            metadataOf(Ticket.class, InventoryItem.class));
    assertEquals(
        List.of("inventory_items", "tickets"),
        schemas.stream().map(TableSchema::getName).collect(Collectors.toList()));
  }

  @Test
  void hibernatePathHonorsThePhysicalNamingStrategy() {
    // The non-default-naming case bothPathsProduceIdenticalJson cannot cover: Shipment.parcelCount
    // has no @Column(name). Under CamelCaseToUnderscoresNamingStrategy Hibernate stores it as
    // parcel_count; the boot Column carries that name and this path emits it. The metamodel path rebuilds the
    // name from the annotation and emits parcelCount, the documented limit of that path (default
    // naming only), so the two paths agree only under default naming. An override keyed by
    // "parcel_count" therefore applies to the Hibernate path and is refused as unknown by the other.
    StandardServiceRegistry camel =
        Fixtures.builder()
            .applySetting(
                AvailableSettings.PHYSICAL_NAMING_STRATEGY,
                CamelCaseToUnderscoresNamingStrategy.class.getName())
            .build();
    try {
      Metadata md = new MetadataSources(camel).addAnnotatedClasses(Shipment.class).buildMetadata();
      assertEquals(List.of("id", "parcel_count"), names(CfqJpa.fromHibernateMetadata(md).get(0)));
      try (SessionFactory sf = md.buildSessionFactory()) {
        assertEquals(
            List.of("id", "parcelCount"), names(CfqJpa.tableSchema(Fixtures.entity(sf, Shipment.class))));
      }
    } finally {
      StandardServiceRegistryBuilder.destroy(camel);
    }
  }

  @Test
  void formulaIsRefusedInHibernatePath() {
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Audit.class)));
    assertEquals("audits", e.getTable());
    assertEquals("doubled", e.getColumn());
    assertEquals("formula", e.getSourceType());
  }

  @Test
  void yesNoConverterBooleanIsRefusedAsCharacterInHibernatePath() {
    // By storage type: YesNoConverter writes a CHAR(1) whose JDBC Java type is Character, which the
    // type table refuses; the domain type Boolean is never consulted. archived sorts first after id.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Flag.class)));
    assertEquals("flags", e.getTable());
    assertEquals("archived", e.getColumn());
    assertEquals("java.lang.Character", e.getSourceType());
  }

  @Test
  void converterEnumIsStringByStorageTypeInHibernatePath() {
    // priority_code is an enum with no @Enumerated stored through PriorityCodeConverter as a VARCHAR:
    // by storage type it is STRING, where the domain type would have said INTEGER. flagged is a Boolean
    // stored through NumericBooleanConverter as an INTEGER 0/1: by storage type it is INTEGER, where the
    // domain type would have said BOOLEAN.
    TableSchema s =
        CfqJpa.fromHibernateMetadata(
                metadataOf(Flag.class), Map.of("flags", Map.of("archived", QsType.STRING)))
            .get(0);
    assertEquals(List.of("id", "archived", "flagged", "priority_code"), names(s));
    assertEquals(QsType.STRING, byName(s).get("priority_code").getQsType());
    assertEquals(QsType.INTEGER, byName(s).get("flagged").getQsType());
    assertEquals(QsType.STRING, byName(s).get("archived").getQsType());
  }

  @Test
  void autoApplyConverterIsReadByStorageTypeInHibernatePath() {
    // Gauge.level is a Short converted by an auto-applied converter to a VARCHAR, and
    // Gauge.armed a Boolean converted by a class-level @Convert to a CHAR(1). The boot model's resolved mapping
    // knows both: armed arrives as Character and is refused (first in canonical order: id, armed, level), level
    // arrives as String and is STRING, where the metamodel path says INTEGER (its documented limit).
    // An auto-applied converter is bound only when its class is a registered annotated class of the SAME
    // metadata: metadataOf here builds its own MetadataSources, so the converter is added
    // beside Gauge; without it level would arrive as Short and read INTEGER on both paths.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Gauge.class, ShortAsStringConverter.class)));
    assertEquals("armed", e.getColumn());
    assertEquals("java.lang.Character", e.getSourceType());
    TableSchema s =
        CfqJpa.fromHibernateMetadata(
                metadataOf(Gauge.class, ShortAsStringConverter.class),
                Map.of("gauges", Map.of("armed", QsType.STRING)))
            .get(0);
    assertEquals(QsType.STRING, byName(s).get("level").getQsType());
  }

  @Test
  void secondaryTableColumnIsRefusedInHibernatePath() {
    // A column whose boot Value.getTable() is not pc.getTable() is not a column of
    // this table; Profile.bio lives in profile_details and is refused naming that table (the metamodel path
    // refuses it too, from @Column(table)). Canonical order of profiles: id, bio, handle.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Profile.class)));
    assertEquals("profiles", e.getTable());
    assertEquals("bio", e.getColumn());
    assertEquals("secondary table \"profile_details\"", e.getSourceType());
  }

  @Test
  void unsignedBigintSpellingIsRefusedInHibernatePath() {
    // The boot Column.getSqlType() carries the columnDefinition BIGINT UNSIGNED,
    // which ddlFamily reads as the unsigned 64-bit family; reading is refused with the DDL text as the
    // source type, total (a plain Long) is INTEGER, and the override is the remedy.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Meter.class)));
    assertEquals("meters", e.getTable());
    assertEquals("reading", e.getColumn());
    assertEquals("BIGINT UNSIGNED", e.getSourceType());
    TableSchema s =
        CfqJpa.fromHibernateMetadata(
                metadataOf(Meter.class), Map.of("meters", Map.of("reading", QsType.DECIMAL)))
            .get(0);
    assertEquals(QsType.DECIMAL, byName(s).get("reading").getQsType());
    assertEquals(QsType.INTEGER, byName(s).get("total").getQsType());
  }

  @Test
  void serialSpellingIsRefusedInHibernatePath() {
    // The boot Column.getSqlType() carries the columnDefinition SERIAL, which ddlFamily reads
    // as the SERIAL family, judged by a dialect hint; the boot Column carries none (the registry's dialect is a boot setting
    // this adapter does not read), so ticket is refused with the DDL text as the source type, the fail-closed side, total (a
    // plain Long) is INTEGER, and the override is the remedy (INTEGER for a PostgreSQL column, DECIMAL for a MySQL one the
    // user knows fits). metadataOf builds Sequence into its own Metadata, as every test here does.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Sequence.class)));
    assertEquals("sequences", e.getTable());
    assertEquals("ticket", e.getColumn());
    assertEquals("SERIAL", e.getSourceType());
    TableSchema s =
        CfqJpa.fromHibernateMetadata(
                metadataOf(Sequence.class), Map.of("sequences", Map.of("ticket", QsType.DECIMAL)))
            .get(0);
    assertEquals(QsType.DECIMAL, byName(s).get("ticket").getQsType());
    assertEquals(QsType.INTEGER, byName(s).get("total").getQsType());
  }

  @Test
  void fromHibernateMetadataBuildsNoSessionFactory() {
    // The adapter NEVER builds a SessionFactory (a build on the caller's registry
    // would run hbm2ddl under create or create-drop and drop the caller's tables). An Integrator registered on
    // the bootstrap registry runs at every SessionFactory build on registries derived from it, so its counter
    // is the measurement: zero after the adapter's call, one after the control's own build.
    AtomicInteger builds = new AtomicInteger();
    BootstrapServiceRegistry bootstrap =
        new BootstrapServiceRegistryBuilder()
            .applyIntegrator(
                new Integrator() {
                  @Override
                  public void integrate(
                      Metadata metadata, BootstrapContext bootstrapContext, SessionFactoryImplementor sf) {
                    builds.incrementAndGet();
                  }

                  @Override
                  public void disintegrate(
                      SessionFactoryImplementor sf, SessionFactoryServiceRegistry serviceRegistry) {}
                })
            .build();
    StandardServiceRegistry watched = Fixtures.builder(bootstrap).build();
    try {
      Metadata md =
          new MetadataSources(watched).addAnnotatedClasses(InventoryItem.class).buildMetadata();
      assertEquals(1, CfqJpa.fromHibernateMetadata(md).size());
      assertEquals(0, builds.get());
      try (SessionFactory control = md.buildSessionFactory()) { // the control: the trap fires on a real build
        assertEquals(1, builds.get());
      }
    } finally {
      StandardServiceRegistryBuilder.destroy(watched);
    }
  }

  @Test
  void entityManagerFactoryOverloadReadsTheMetamodelAndBuildsNothing() {
    // A factory the caller already holds (a SessionFactory is an
    // EntityManagerFactory) is read through the metamodel path, one TableSchema per entity sorted by table name,
    // and nothing is built; it carries the metamodel path's limits, so only entities both paths accept are used.
    Metadata md = metadataOf(Ticket.class, InventoryItem.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      List<TableSchema> schemas = CfqJpa.fromEntityManagerFactory(sf);
      assertEquals(
          List.of("inventory_items", "tickets"),
          schemas.stream().map(TableSchema::getName).collect(Collectors.toList()));
      assertEquals(
          CfqJpa.toJson(CfqJpa.fromHibernateMetadata(md).get(0)), CfqJpa.toJson(schemas.get(0)));
    }
  }

  @Test
  void entityManagerFactoryOverloadRefusesAHierarchyByItsRootAndSkipsTheSubclassByMarker() {
    // A factory holds every entity of the persistence
    // unit, Truck beside its root Vehicle, so the overload can see the hierarchy as the Hibernate path can. It REFUSES
    // the root with the Hibernate path's text (a root with subclasses has columns its own attributes do not list), and
    // SKIPS the subclass by the typed marker isEntitySubclass(), so the one refusal is the root's, by table then entity,
    // and never Truck's "entity subclass of" (which would sort first by column under a hash-ordered Set). Truck's own
    // refusal is stated when it is asked for directly, below. The SINGLE_TABLE pair is refused here, like
    // metadataOf(Vehicle, Truck) under fromHibernateMetadata.
    Metadata md = metadataOf(Vehicle.class, Truck.class, Ticket.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      UnmappedColumnTypeException e =
          assertThrows(UnmappedColumnTypeException.class, () -> CfqJpa.fromEntityManagerFactory(sf));
      assertEquals("vehicles", e.getTable());
      assertEquals("Vehicle", e.getColumn());
      assertEquals("inheritance hierarchy", e.getSourceType());
      UnmappedColumnTypeException direct =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(sf, Truck.class)));
      assertEquals("entity subclass of io.cfq.jpa.fixtures.Vehicle", direct.getSourceType());
    }
  }

  @Test
  void multiEntityEntryPointsCollectUnknownOverrideKeysBehindTypeRefusals() {
    // An unknown override key (refuseUnknownOverrides' IllegalArgumentException) raised on one entity of
    // the walk is COLLECTED like a type refusal, never thrown mid-walk, so the type refusals collected before it are not
    // hidden: a type refusal wins (attachments.content, byte[]), and only with none left does the first unknown-key refusal
    // in walk order (sorted by table) come out, naming its table. Both entry points share the rule.
    Metadata md = metadataOf(Attachment.class, Ticket.class);
    Map<String, Map<String, QsType>> unknownOnTickets = Map.of("tickets", Map.of("nope", QsType.STRING));
    UnmappedColumnTypeException typeWins =
        assertThrows(
            UnmappedColumnTypeException.class, () -> CfqJpa.fromHibernateMetadata(md, unknownOnTickets));
    assertEquals("attachments", typeWins.getTable());
    assertEquals("content", typeWins.getColumn());
    Map<String, Map<String, QsType>> contentOverriddenToo =
        Map.of("attachments", Map.of("content", QsType.STRING), "tickets", Map.of("nope", QsType.STRING));
    IllegalArgumentException unknown =
        assertThrows(
            IllegalArgumentException.class, () -> CfqJpa.fromHibernateMetadata(md, contentOverriddenToo));
    assertEquals("overrides name columns that are not in table \"tickets\": nope", unknown.getMessage());
    // The factory overload reads the metamodel path, which refuses Attachment's embedded dimensions even when
    // content is overridden, so its half of this rule is measured over entities that path accepts.
    try (SessionFactory sf = metadataOf(Meter.class, Ticket.class).buildSessionFactory()) {
      UnmappedColumnTypeException viaFactory =
          assertThrows(
              UnmappedColumnTypeException.class, () -> CfqJpa.fromEntityManagerFactory(sf, unknownOnTickets));
      assertEquals("reading", viaFactory.getColumn());
      Map<String, Map<String, QsType>> readingOverriddenToo =
          Map.of("meters", Map.of("reading", QsType.DECIMAL), "tickets", Map.of("nope", QsType.STRING));
      IllegalArgumentException unknownViaFactory =
          assertThrows(
              IllegalArgumentException.class, () -> CfqJpa.fromEntityManagerFactory(sf, readingOverriddenToo));
      assertEquals("overrides name columns that are not in table \"tickets\": nope", unknownViaFactory.getMessage());
    }
  }

  @Test
  void unknownOverrideTableIsRefusedInHibernatePath() {
    // An OUTER overridesByTable key that names no table of the
    // model is REFUSED, never ignored (a misspelled table key would otherwise silently apply
    // nothing), with the ONE text every language uses; a Map has no order, so two unknown keys are listed in UTF-16
    // code-unit order (Zz before aa). It is raised BEFORE any table is read, so it wins over a type refusal (with
    // Attachment's byte[] in the model the outer refusal still comes out first) and over an inner unknown-column key.
    Metadata md = metadataOf(Ticket.class, InventoryItem.class);
    IllegalArgumentException one =
        assertThrows(
            IllegalArgumentException.class,
            () -> CfqJpa.fromHibernateMetadata(md, Map.of("ghost", Map.of("id", QsType.STRING))));
    assertEquals("overrides name tables that are not in the model: ghost", one.getMessage());
    IllegalArgumentException two =
        assertThrows(
            IllegalArgumentException.class,
            () ->
                CfqJpa.fromHibernateMetadata(
                    md, Map.of("aa", Map.of("id", QsType.STRING), "Zz", Map.of("id", QsType.STRING))));
    assertEquals("overrides name tables that are not in the model: Zz, aa", two.getMessage());
    Metadata withBytes = metadataOf(Attachment.class, Ticket.class);
    IllegalArgumentException outerWinsOverType =
        assertThrows(
            IllegalArgumentException.class,
            () -> CfqJpa.fromHibernateMetadata(withBytes, Map.of("ghost", Map.of("id", QsType.STRING))));
    assertEquals("overrides name tables that are not in the model: ghost", outerWinsOverType.getMessage());
    IllegalArgumentException tableBeforeColumn =
        assertThrows(
            IllegalArgumentException.class,
            () ->
                CfqJpa.fromHibernateMetadata(
                    withBytes,
                    Map.of(
                        "attachments", Map.of("content", QsType.STRING),
                        "tickets", Map.of("nope", QsType.STRING),
                        "ghost", Map.of("id", QsType.STRING))));
    assertEquals("overrides name tables that are not in the model: ghost", tableBeforeColumn.getMessage());
  }

  @Test
  void unknownOverrideTableIsRefusedInEntityManagerFactoryOverload() {
    // The same rule on the factory overload; the table set is read with the
    // comparator's non-throwing rawTableName over every entity the factory holds.
    Metadata md = metadataOf(Ticket.class, InventoryItem.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      IllegalArgumentException e =
          assertThrows(
              IllegalArgumentException.class,
              () -> CfqJpa.fromEntityManagerFactory(sf, Map.of("ghost", Map.of("id", QsType.STRING))));
      assertEquals("overrides name tables that are not in the model: ghost", e.getMessage());
      assertEquals(2, CfqJpa.fromEntityManagerFactory(sf, Map.of("tickets", Map.of())).size()); // a known table: no refusal
    }
  }

  @Test
  void timeOfDayIsRefusedInHibernatePath() {
    // ends_at arrives as LocalTime from the resolved JDBC mapping and is refused
    // by the type table; opens_at is a LocalDateTime whose columnDefinition type word is time, the one DDL
    // spelling read for this purpose, and is refused by it before the type table is consulted. Canonical
    // order visits ends_at first; the overrides map is the remedy.
    UnmappedColumnTypeException byType =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(Clock.class)));
    assertEquals("clocks", byType.getTable());
    assertEquals("ends_at", byType.getColumn());
    assertEquals("java.time.LocalTime", byType.getSourceType());
    UnmappedColumnTypeException bySpelling =
        assertThrows(
            UnmappedColumnTypeException.class,
            () ->
                CfqJpa.fromHibernateMetadata(
                    metadataOf(Clock.class), Map.of("clocks", Map.of("ends_at", QsType.STRING))));
    assertEquals("opens_at", bySpelling.getColumn());
    assertEquals("time(6)", bySpelling.getSourceType());
    TableSchema s =
        CfqJpa.fromHibernateMetadata(
                metadataOf(Clock.class),
                Map.of("clocks", Map.of("ends_at", QsType.STRING, "opens_at", QsType.DATETIME)))
            .get(0);
    assertEquals(List.of("id", "ends_at", "opens_at"), names(s));
  }

  // ---- one storage column mapped by more than one attribute: both paths pick the same owner ----

  @Test
  void bothPathsAgreeOnAColumnSeveralAttributesMap() {
    // Aliased maps id twice (the key and a read-only alias) and status twice (a writable String and a
    // read-only enum). The key owns id, never nullable, and the writable String owns status.
    Metadata md = metadataOf(Aliased.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      String viaMetamodel = CfqJpa.toJson(CfqJpa.tableSchema(Fixtures.entity(sf, Aliased.class)));
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md).get(0);
      assertEquals(viaMetamodel, CfqJpa.toJson(viaHibernate));
      assertEquals(Boolean.FALSE, byName(viaHibernate).get("id").getNullable());
      assertEquals(QsType.STRING, byName(viaHibernate).get("status").getQsType());
      assertEquals(Boolean.TRUE, byName(viaHibernate).get("status").getNullable());
    }
  }

  @Test
  void theOwnerDoesNotDependOnWhichPropertySortsLast() {
    // AliasedEarly names the writable String aStatus, which sorts before the read-only enum status, the
    // reverse of Aliased. A reader that let the last property visited win would say INTEGER here.
    Metadata md = metadataOf(AliasedEarly.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      String viaMetamodel = CfqJpa.toJson(CfqJpa.tableSchema(Fixtures.entity(sf, AliasedEarly.class)));
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md).get(0);
      assertEquals(viaMetamodel, CfqJpa.toJson(viaHibernate));
      assertEquals(QsType.STRING, byName(viaHibernate).get("status").getQsType());
      assertEquals(Boolean.FALSE, byName(viaHibernate).get("id").getNullable());
    }
  }

  @Test
  void twoReadOnlyAttributesOnOneColumnAreRefusedOnBothPaths() {
    Metadata md = metadataOf(ReadOnlyPair.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      UnmappedColumnTypeException viaMetamodel =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(sf, ReadOnlyPair.class)));
      UnmappedColumnTypeException viaHibernate =
          assertThrows(UnmappedColumnTypeException.class, () -> CfqJpa.fromHibernateMetadata(md));
      assertEquals("read_only_pairs", viaHibernate.getTable());
      assertEquals("tag", viaHibernate.getColumn());
      assertEquals(
          "column mapped only by read-only attributes: tagA, tagB", viaHibernate.getSourceType());
      assertEquals(viaMetamodel.getTable(), viaHibernate.getTable());
      assertEquals(viaMetamodel.getColumn(), viaHibernate.getColumn());
      assertEquals(viaMetamodel.getSourceType(), viaHibernate.getSourceType());
    }
  }

  @Test
  void anOverridesEntryLiftsTheRefusalOfAColumnOnlyReadOnlyAttributesMapOnBothPaths() {
    Metadata md = metadataOf(ReadOnlyPair.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      Map<String, QsType> tag = Map.of("tag", QsType.STRING);
      TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, ReadOnlyPair.class), tag);
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md, Map.of("read_only_pairs", tag)).get(0);
      assertEquals(CfqJpa.toJson(viaMetamodel), CfqJpa.toJson(viaHibernate));
      assertEquals(QsType.STRING, byName(viaHibernate).get("tag").getQsType());
      assertEquals(Boolean.TRUE, byName(viaHibernate).get("tag").getNullable());
      assertEquals(List.of("id", "tag"), names(viaHibernate));
      // the same fixture without the entry is still refused on both paths (see the row above)
      assertThrows(
          UnmappedColumnTypeException.class,
          () -> CfqJpa.tableSchema(Fixtures.entity(sf, ReadOnlyPair.class)));
      assertThrows(UnmappedColumnTypeException.class, () -> CfqJpa.fromHibernateMetadata(md));
    }
  }

  @Test
  void aColumnOnlyReadOnlyAttributesMapIsNotNullWhenEveryOneSaysSoAndNullableOtherwise() {
    // tagA says NOT NULL and tagB does not: the overridden column is nullable, on both paths
    Metadata md = metadataOf(ReadOnlyMixed.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      Map<String, QsType> tag = Map.of("tag", QsType.STRING);
      TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, ReadOnlyMixed.class), tag);
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md, Map.of("read_only_mixed", tag)).get(0);
      assertEquals(CfqJpa.toJson(viaMetamodel), CfqJpa.toJson(viaHibernate));
      assertEquals(Boolean.TRUE, byName(viaHibernate).get("tag").getNullable());
    }
  }

  @Test
  void aColumnOnlyReadOnlyAttributesMapIsNotNullWhenEveryOneIsNotNull() {
    // Both attributes say NOT NULL: the overridden column is NOT NULL on both paths. A rule that always
    // answered nullable would pass the mixed row above and fail this one.
    Metadata md = metadataOf(ReadOnlyStrict.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      Map<String, QsType> tag = Map.of("tag", QsType.STRING);
      TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, ReadOnlyStrict.class), tag);
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md, Map.of("read_only_strict", tag)).get(0);
      assertEquals(CfqJpa.toJson(viaMetamodel), CfqJpa.toJson(viaHibernate));
      assertEquals(Boolean.FALSE, byName(viaMetamodel).get("tag").getNullable());
      assertEquals(Boolean.FALSE, byName(viaHibernate).get("tag").getNullable());
    }
  }

  @Test
  void anOverriddenColumnOfReadOnlyAttributesHasNoDescriptionWhenTheirCommentsDiffer() {
    // tagA and tagB carry different comments: neither is more the column's description, so there is none.
    // kindA and kindB carry the same comment, which the column keeps. Both paths agree.
    Metadata md = metadataOf(ReadOnlyNotes.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      Map<String, QsType> both = Map.of("tag", QsType.STRING, "kind", QsType.STRING);
      TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, ReadOnlyNotes.class), both);
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md, Map.of("read_only_notes", both)).get(0);
      assertEquals(CfqJpa.toJson(viaMetamodel), CfqJpa.toJson(viaHibernate));
      for (TableSchema schema : List.of(viaMetamodel, viaHibernate)) {
        assertNull(byName(schema).get("tag").getDescription());
        assertEquals("shared note", byName(schema).get("kind").getDescription());
      }
    }
  }

  // ---- a class-level @AttributeOverride on an entity or on a mapped superclass ----

  @Test
  void bothPathsAgreeOnAnOverrideOfTheClassesOwnAttribute() {
    // BadOverrides renames body, which it declares itself. Hibernate 6.6.4 boots it and the override wins
    // over the member's own @Column (y, not body); the metamodel path copies that.
    Metadata md = metadataOf(BadOverrides.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md).get(0);
      TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, BadOverrides.class));
      assertTrue(names(viaHibernate).contains("y"), names(viaHibernate).toString());
      assertTrue(!names(viaHibernate).contains("body"), names(viaHibernate).toString());
      assertEquals(CfqJpa.toJson(viaHibernate), CfqJpa.toJson(viaMetamodel));
    }
  }

  @Test
  void bothPathsIgnoreAnOverrideThatNamesNoAttribute() {
    // "nope" matches nothing and Hibernate ignores it: no column x and no refusal, on either path.
    Metadata md = metadataOf(BadOverrides.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md).get(0);
      TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, BadOverrides.class));
      for (TableSchema schema : List.of(viaHibernate, viaMetamodel)) {
        assertTrue(!names(schema).contains("x") && !names(schema).contains("nope"), names(schema).toString());
        assertEquals(List.of("ok_id", "created_at", "y"), names(schema));
      }
    }
  }

  @Test
  void bothPathsAgreeOnAnOverrideOfAnInheritedCollection() {
    // Shelf overrides addresses.city of an inherited element collection. A collection is not a column of the
    // shelves table: both paths map the entity's own columns and the metamodel path does not refuse.
    Metadata md = metadataOf(Shelf.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md).get(0);
      TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, Shelf.class));
      assertEquals(List.of("id", "body"), names(viaHibernate));
      assertEquals(CfqJpa.toJson(viaHibernate), CfqJpa.toJson(viaMetamodel));
    }
  }

  @Test
  void bothPathsAgreeOnAClassLevelAttributeOverrideOfAnInheritedColumn() {
    // Renamed overrides both of its mapped superclass's columns; Leaf sits two mapped superclasses below
    // them and renames id again, so the nearer override wins. Hibernate honors both; so must the metamodel.
    for (Class<?> entity : List.of(Renamed.class, Leaf.class)) {
      Metadata md = metadataOf(entity);
      try (SessionFactory sf = md.buildSessionFactory()) {
        TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, entity));
        TableSchema viaHibernate = CfqJpa.fromHibernateMetadata(md).get(0);
        assertEquals(CfqJpa.toJson(viaHibernate), CfqJpa.toJson(viaMetamodel), entity.getSimpleName());
      }
    }
  }

  @Test
  void hibernateHonorsADottedOverrideOfAnInheritedEmbeddableAttribute() {
    // The metamodel path refuses this override by name (see its row); this path flattens the embeddable
    // and names the renamed column.
    TableSchema schema = CfqJpa.fromHibernateMetadata(metadataOf(Shop.class)).get(0);
    assertEquals(List.of("id", "body", "shop_city", "zip"), names(schema));
  }

  // ---- names read from the annotation are trimmed, and a blank one is the implicit name ----

  @Test
  void bothPathsAgreeOnPaddedColumnAndTableNames() {
    // " status " and " padded_table " are stored trimmed by Hibernate; the metamodel path trims the same.
    Metadata md = metadataOf(Padded.class, PaddedTable.class);
    try (SessionFactory sf = md.buildSessionFactory()) {
      for (Class<?> entity : List.of(Padded.class, PaddedTable.class)) {
        TableSchema viaMetamodel = CfqJpa.tableSchema(Fixtures.entity(sf, entity));
        TableSchema viaHibernate =
            CfqJpa.fromHibernateMetadata(md).stream()
                .filter(t -> t.getName().equals(viaMetamodel.getName()))
                .findFirst()
                .orElseThrow();
        assertEquals(CfqJpa.toJson(viaMetamodel), CfqJpa.toJson(viaHibernate));
      }
    }
  }

  // ---- a time-of-day column the Hibernate path resolves from @Temporal(TIME) ----

  @Test
  void aTemporalTimeIsRefusedOnTheHibernatePathToo() {
    // Hibernate 6.6.4 resolves @Temporal(TIME) on a Date to java.sql.Time, which the type table does not
    // map, so this path needs no @Temporal read: starts_at is refused, where day_d (DATE) and moment_ts
    // (TIMESTAMP) on the same Java type map. A Calendar is refused whatever its temporal type, so
    // ends_at says nothing about the annotation and is overridden to reach the Date column. The texts
    // differ from the metamodel path's (it names the annotation and the declared type, this path the
    // resolved type).
    Metadata md = metadataOf(Temporals.class);
    UnmappedColumnTypeException second =
        assertThrows(
            UnmappedColumnTypeException.class,
            () ->
                CfqJpa.fromHibernateMetadata(
                    md, Map.of("temporals", Map.of("ends_at", QsType.STRING))));
    assertEquals("starts_at", second.getColumn());
    assertEquals("java.sql.Time", second.getSourceType());
    TableSchema schema =
        CfqJpa.fromHibernateMetadata(
                md, Map.of("temporals", Map.of("ends_at", QsType.STRING, "starts_at", QsType.STRING)))
            .get(0);
    assertEquals(QsType.DATETIME, byName(schema).get("day_d").getQsType());
    assertEquals(QsType.DATETIME, byName(schema).get("moment_ts").getQsType());
  }

  // ---- a SQL TIME column reached by the JDBC type ----

  @Test
  void aTimeJdbcTypeOnAJavaTypeTheTableMapsIsRefused() {
    // at_date is a java.util.Date and at_stamp a LocalDateTime, both of which the type table maps, but
    // each is bound to a TIME JDBC type, so the column holds a time of day. The refusal reads the
    // resolved JDBC type, not the Java type, and the overrides map is the remedy.
    Metadata md = metadataOf(JdbcTimes.class);
    UnmappedColumnTypeException first =
        assertThrows(UnmappedColumnTypeException.class, () -> CfqJpa.fromHibernateMetadata(md));
    assertEquals("jdbc_times", first.getTable());
    assertEquals("at_date", first.getColumn());
    // the storage Java type Hibernate binds a Date to, then the JDBC type that makes it a time of day
    assertEquals("java.sql.Timestamp (jdbc type TIME)", first.getSourceType());
    UnmappedColumnTypeException second =
        assertThrows(
            UnmappedColumnTypeException.class,
            () ->
                CfqJpa.fromHibernateMetadata(
                    md, Map.of("jdbc_times", Map.of("at_date", QsType.STRING))));
    assertEquals("at_stamp", second.getColumn());
    assertEquals("java.time.LocalDateTime (jdbc type TIME)", second.getSourceType());
    TableSchema schema =
        CfqJpa.fromHibernateMetadata(
                md,
                Map.of("jdbc_times", Map.of("at_date", QsType.STRING, "at_stamp", QsType.STRING)))
            .get(0);
    assertEquals(QsType.STRING, byName(schema).get("at_date").getQsType());
    assertEquals(QsType.STRING, byName(schema).get("at_stamp").getQsType());
  }

  // ---- two writable attributes on one column reach the owner refusal on this path ----

  @Test
  void twoWritableAttributesOnOneColumnAreRefusedOnTheHibernatePath() {
    // Hibernate rejects the duplicate column when a SessionFactory is built, and this path never builds
    // one, so the shared owner refusal is reachable here.
    Metadata md = metadataOf(TwoWritable.class);
    UnmappedColumnTypeException refusal =
        assertThrows(UnmappedColumnTypeException.class, () -> CfqJpa.fromHibernateMetadata(md));
    assertEquals("two_writable", refusal.getTable());
    assertEquals("status", refusal.getColumn());
    assertEquals(
        "column mapped by more than one writable attribute: first, second", refusal.getSourceType());
  }
}
