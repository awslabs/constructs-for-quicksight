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
import io.cfq.jpa.fixtures.Attachment;
import io.cfq.jpa.fixtures.Audit;
import io.cfq.jpa.fixtures.BadOverrides;
import io.cfq.jpa.fixtures.Claims;
import io.cfq.jpa.fixtures.Clock;
import io.cfq.jpa.fixtures.Counter;
import io.cfq.jpa.fixtures.Fixtures;
import io.cfq.jpa.fixtures.Flag;
import io.cfq.jpa.fixtures.Gauge;
import io.cfq.jpa.fixtures.GetterTime;
import io.cfq.jpa.fixtures.InventoryItem;
import io.cfq.jpa.fixtures.Leaf;
import io.cfq.jpa.fixtures.LoneTick;
import io.cfq.jpa.fixtures.Meter;
import io.cfq.jpa.fixtures.Note;
import io.cfq.jpa.fixtures.Owner;
import io.cfq.jpa.fixtures.Padded;
import io.cfq.jpa.fixtures.PaddedTable;
import io.cfq.jpa.fixtures.Parcel;
import io.cfq.jpa.fixtures.Plain;
import io.cfq.jpa.fixtures.Profile;
import io.cfq.jpa.fixtures.QuotedColumn;
import io.cfq.jpa.fixtures.QuotedTable;
import io.cfq.jpa.fixtures.Renamed;
import io.cfq.jpa.fixtures.Separated;
import io.cfq.jpa.fixtures.Sequence;
import io.cfq.jpa.fixtures.Shelf;
import io.cfq.jpa.fixtures.Shop;
import io.cfq.jpa.fixtures.Solo;
import io.cfq.jpa.fixtures.Stamped;
import io.cfq.jpa.fixtures.Switchboard;
import io.cfq.jpa.fixtures.Tagged;
import io.cfq.jpa.fixtures.Temporals;
import io.cfq.jpa.fixtures.Ticket;
import io.cfq.jpa.fixtures.TierA;
import io.cfq.jpa.fixtures.TierB;
import io.cfq.jpa.fixtures.TierC;
import io.cfq.jpa.fixtures.Truck;
import io.cfq.jpa.fixtures.Vehicle;
import jakarta.persistence.Column;
import jakarta.persistence.metamodel.EntityType;
import jakarta.persistence.metamodel.SingularAttribute;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.hibernate.SessionFactory;
import org.hibernate.boot.Metadata;
import org.hibernate.boot.model.naming.Identifier;
import org.hibernate.boot.registry.StandardServiceRegistry;
import org.hibernate.boot.registry.StandardServiceRegistryBuilder;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

class CfqJpaMetamodelTest {
  static final Path GOLDEN = Paths.get("..", "..", "testdata", "expected", "inventory_item.json");
  static final ObjectMapper MAPPER = new ObjectMapper();
  static StandardServiceRegistry registry;
  static SessionFactory sf;

  @BeforeAll
  static void boot() {
    registry = Fixtures.registry();
    sf = Fixtures.sessionFactory(registry);
  }

  @AfterAll
  static void shutdown() {
    sf.close();
    StandardServiceRegistryBuilder.destroy(registry);
  }

  static JsonNode golden() throws IOException {
    return MAPPER.readTree(Files.readString(GOLDEN));
  }

  static JsonNode withoutProvenance(String json) throws IOException {
    ObjectNode node = (ObjectNode) MAPPER.readTree(json);
    node.remove("provenance");
    return node;
  }

  @Test
  void inventoryItemMatchesTheSharedGolden() throws IOException {
    TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(sf, InventoryItem.class));
    assertEquals(golden(), withoutProvenance(CfqJpa.toJson(schema)));
  }

  @Test
  void provenanceNamesAdapterAndEntityClass() {
    TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(sf, InventoryItem.class));
    assertEquals("cfq-jpa", schema.getProvenance().getAdapter());
    assertEquals("io.cfq.jpa.fixtures.InventoryItem", schema.getProvenance().getSource());
  }

  @Test
  void columnsAreInCanonicalOrder() {
    // Zone (capital Z) sorts right after the primary key; 📦_count (UTF-16 D83D DCE6) sorts second to
    // last and ﬁll_pct (FB01) last under String.compareTo. A Collator or a case-folding sort moves
    // Zone; a code-point sort (codePoints()) swaps the last two.
    TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(sf, InventoryItem.class));
    assertEquals(
        "id,Zone,in_stock,quantity_on_hand,received_at,sku,status,unit_price,weight_kg,📦_count,ﬁll_pct",
        schema.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.joining(",")));
  }

  @Test
  void columnNamesAreStorageNamesNotAttributeNames() {
    // The attribute is fillPct; the column the ORM resolved is ﬁll_pct: adapters emit the storage name.
    TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(sf, InventoryItem.class));
    List<String> names =
        schema.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.toList());
    assertTrue(names.contains("ﬁll_pct") && names.contains("📦_count"));
    assertTrue(!names.contains("fillPct") && !names.contains("boxCount") && !names.contains("zone"));
  }

  @Test
  void byteArrayIsRefusedFirstInCanonicalOrder() {
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Attachment.class)));
    assertEquals(
        "unmapped column type: table \"attachments\", column \"content\", source type \"byte[]\"",
        e.getMessage());
  }

  @Test
  void overridesAreKeyedByTheStorageName() {
    // The field is rawContent, the column is content. An override keyed by the field name names no
    // column of the table and is REFUSED before any column is mapped; one keyed by the storage name
    // clears the type refusal, and the next refusal in canonical order is dimensions.
    IllegalArgumentException byField =
        assertThrows(
            IllegalArgumentException.class,
            () ->
                CfqJpa.tableSchema(
                    Fixtures.entity(sf, Attachment.class), Map.of("rawContent", QsType.STRING)));
    assertEquals(
        "overrides name columns that are not in table \"attachments\": rawContent",
        byField.getMessage());
    UnmappedColumnTypeException byColumn =
        assertThrows(
            UnmappedColumnTypeException.class,
            () ->
                CfqJpa.tableSchema(
                    Fixtures.entity(sf, Attachment.class), Map.of("content", QsType.STRING)));
    assertEquals("dimensions", byColumn.getColumn());
  }

  @Test
  void unknownOverrideKeyIsRefused() {
    // Every unknown key is listed. A Map has no insertion order, so this adapter lists them in
    // canonical (UTF-16 code-unit) order: rawContent before zzz.
    IllegalArgumentException e =
        assertThrows(
            IllegalArgumentException.class,
            () ->
                CfqJpa.tableSchema(
                    Fixtures.entity(sf, InventoryItem.class),
                    Map.of("zzz", QsType.STRING, "rawContent", QsType.STRING, "sku", QsType.STRING)));
    assertEquals(
        "overrides name columns that are not in table \"inventory_items\": rawContent, zzz",
        e.getMessage());
  }

  @Test
  void embeddedIsRefusedOnceContentIsOverridden() {
    // Canonical order of attachments is id, content, dimensions, external_ref: with content overridden
    // the next refusal is the embedded dimensions, and external_ref (the UUID exception) is never
    // reached in this path; the Hibernate path proves the UUID mapping, where dimensions is flattened
    // instead of refused. An override keyed by "dimensions" would not rescue it either: the embedded
    // check runs before the override lookup.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () ->
                CfqJpa.tableSchema(
                    Fixtures.entity(sf, Attachment.class),
                    Map.of("content", QsType.STRING, "dimensions", QsType.STRING)));
    assertEquals("attachments", e.getTable());
    assertEquals("dimensions", e.getColumn());
    assertEquals("embedded io.cfq.jpa.fixtures.Dimensions", e.getSourceType());
  }

  @Test
  void convertedAttributeIsRefusedWithoutAnOverrideInMetamodelPath() {
    // By storage type: the metamodel exposes the domain type (Boolean, an enum), not what the
    // converter writes, so a @Convert attribute is refused until an override names its column. Canonical
    // order of flags is id, archived, flagged, priority_code, so archived is named first.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Flag.class)));
    assertEquals("archived", e.getColumn());
    assertEquals("converted org.hibernate.type.YesNoConverter", e.getSourceType());
    TableSchema schema =
        CfqJpa.tableSchema(
            Fixtures.entity(sf, Flag.class),
            Map.of("archived", QsType.STRING, "flagged", QsType.INTEGER, "priority_code", QsType.STRING));
    assertEquals(
        "id,archived,flagged,priority_code",
        schema.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.joining(",")));
  }

  @Test
  void classLevelConvertIsRefusedInMetamodelPath() {
    // A class-level @Convert(attributeName = "armed") is a converter the metamodel path CAN see (it
    // reads the entity class), so armed is refused like a member @Convert. Canonical order of gauges is
    // id, armed, level.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Gauge.class)));
    assertEquals("gauges", e.getTable());
    assertEquals("armed", e.getColumn());
    assertEquals("converted org.hibernate.type.YesNoConverter", e.getSourceType());
  }

  @Test
  void autoApplyConverterIsTheMetamodelPathLimit() {
    // The half the metamodel path CANNOT close: level is a Short converted by an auto-applied converter
    // that nothing on the attribute or the class announces, so this path maps it by its Java type
    // (INTEGER) where the database holds a VARCHAR. This test pins the LIMIT, so a change in either
    // direction is noticed; the Hibernate path reads the storage type and gives STRING, and the README
    // sends a user with auto-applied converters there.
    TableSchema schema =
        CfqJpa.tableSchema(Fixtures.entity(sf, Gauge.class), Map.of("armed", QsType.STRING));
    Map<String, QsType> types =
        schema.getColumns().stream()
            .collect(Collectors.toMap(ColumnSchema::getName, ColumnSchema::getQsType));
    assertEquals(QsType.INTEGER, types.get("level"));
  }

  @Test
  void formulaIsRefusedInMetamodelPath() {
    // Two formulas, doubled and tripled; the metamodel hands attributes back as a Set, so the refusals
    // raised while the names are collected are gathered and the canonical-first one, doubled, is thrown
    // whatever the hash order.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Audit.class)));
    assertEquals("audits", e.getTable());
    assertEquals("doubled", e.getColumn());
    assertEquals("formula", e.getSourceType());
  }

  @Test
  void unsignedBigintSpellingIsRefused() {
    // A columnDefinition of BIGINT UNSIGNED marks an unsigned 64-bit storage type on a Long the table
    // would otherwise map, so it is refused with the DDL text as the source type; the overrides map
    // (DECIMAL for a column the user knows fits) is the remedy, and total, a plain Long, is INTEGER.
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Meter.class)));
    assertEquals("meters", e.getTable());
    assertEquals("reading", e.getColumn());
    assertEquals("BIGINT UNSIGNED", e.getSourceType());
    TableSchema schema =
        CfqJpa.tableSchema(Fixtures.entity(sf, Meter.class), Map.of("reading", QsType.DECIMAL));
    Map<String, QsType> types =
        schema.getColumns().stream()
            .collect(Collectors.toMap(ColumnSchema::getName, ColumnSchema::getQsType));
    assertEquals(QsType.DECIMAL, types.get("reading"));
    assertEquals(QsType.INTEGER, types.get("total"));
  }

  @Test
  void serialSpellingIsRefused() {
    // A first word serial is judged by a CALLER-SUPPLIED dialect hint (MySQL's SERIAL is BIGINT UNSIGNED
    // NOT NULL AUTO_INCREMENT UNIQUE and refuses; under a hint naming PostgreSQL or another allowlisted
    // dialect the word is no family and the language type decides; a hint outside the closed allowlist is
    // no hint). The Java entry points take no hint because a JPA columnDefinition is dialect-less text,
    // so the metamodel path refuses it with the DDL text as the source type, the fail-closed side; the
    // overrides map (DECIMAL for a column the user knows fits, INTEGER for a PostgreSQL column) is the
    // remedy, and total, a plain Long, is INTEGER. Sequence is booted here, in its own factory, and not
    // in the shared one (Fixtures.ENTITIES leaves it out), so a boot rejection stays in this test.
    try (SessionFactory own = Fixtures.sessionFactory(registry, Sequence.class)) {
      UnmappedColumnTypeException e =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, Sequence.class)));
      assertEquals("sequences", e.getTable());
      assertEquals("ticket", e.getColumn());
      assertEquals("SERIAL", e.getSourceType());
      TableSchema schema =
          CfqJpa.tableSchema(Fixtures.entity(own, Sequence.class), Map.of("ticket", QsType.DECIMAL));
      Map<String, QsType> types =
          schema.getColumns().stream()
              .collect(Collectors.toMap(ColumnSchema::getName, ColumnSchema::getQsType));
      assertEquals(QsType.DECIMAL, types.get("ticket"));
      assertEquals(QsType.INTEGER, types.get("total"));
    }
  }

  @Test
  void entitySubclassIsRefused() {
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Truck.class)));
    assertEquals("vehicles", e.getTable());
    assertEquals("Truck", e.getColumn());
    assertEquals("entity subclass of io.cfq.jpa.fixtures.Vehicle", e.getSourceType());
  }

  @Test
  void enumWithoutEnumeratedIsInteger() {
    TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(sf, Ticket.class));
    Map<String, QsType> types =
        schema.getColumns().stream()
            .collect(Collectors.toMap(ColumnSchema::getName, ColumnSchema::getQsType));
    assertEquals(QsType.INTEGER, types.get("priority"));
  }

  @Test
  void columnDefinitionIsIgnored() {
    // DDL text is ignored (jsonb on a String is STRING) except the four families basicType reads: uuid
    // marks the UUID exception and maps even a byte[] to STRING; a time word, an unsigned 64-bit spelling
    // and serial are refused (their own tests are above).
    TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(sf, Ticket.class));
    Map<String, ColumnSchema> cols =
        schema.getColumns().stream().collect(Collectors.toMap(ColumnSchema::getName, c -> c));
    assertEquals(QsType.STRING, cols.get("notes").getQsType());
    assertEquals(Boolean.TRUE, cols.get("notes").getNullable());
    assertNull(cols.get("notes").getDescription());
    assertEquals(QsType.STRING, cols.get("ref").getQsType());
  }

  @Test
  void timeOfDayTypesAreRefusedWithTheOverrideAsRemedy() {
    // QuickSight has no time-of-day type and no measurement says how a time-only column declared
    // DATETIME ingests, so LocalTime is refused by the type table and a columnDefinition whose type
    // word is time, the one DDL spelling read for this purpose, refuses a LocalDateTime the table would
    // otherwise map; the overrides map is the remedy. Canonical order visits ends_at before opens_at.
    UnmappedColumnTypeException byType =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Clock.class)));
    assertEquals("clocks", byType.getTable());
    assertEquals("ends_at", byType.getColumn());
    assertEquals("java.time.LocalTime", byType.getSourceType());
    UnmappedColumnTypeException bySpelling =
        assertThrows(
            UnmappedColumnTypeException.class,
            () ->
                CfqJpa.tableSchema(
                    Fixtures.entity(sf, Clock.class), Map.of("ends_at", QsType.STRING)));
    assertEquals("opens_at", bySpelling.getColumn());
    assertEquals("time(6)", bySpelling.getSourceType());
    TableSchema schema =
        CfqJpa.tableSchema(
            Fixtures.entity(sf, Clock.class),
            Map.of("ends_at", QsType.STRING, "opens_at", QsType.DATETIME));
    assertEquals(
        "id,ends_at,opens_at",
        schema.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.joining(",")));
  }

  @Test
  void lineOrParagraphSeparatorInAColumnNameIsWrittenRaw() {
    // A name holding U+2028 is emitted like any other, and the writer (Jackson with the custom escapes)
    // writes the character raw, never as a unicode escape. The name reaches the entity through a
    // compile-time constant built with a (char) 0x2028 cast, so this test runs through an entity as the
    // .NET, GORM and ent separator tests do. Separated is booted here, in its own factory, and not in
    // the shared one (Fixtures.ENTITIES leaves it out), so a Hibernate rejection of the separator name
    // at boot fails this test alone.
    try (SessionFactory own = Fixtures.sessionFactory(registry, Separated.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Separated.class));
      assertEquals(
          "id," + Separated.MARKER_COLUMN,
          schema.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.joining(",")));
      String json = CfqJpa.toJson(schema);
      assertEquals(true, json.contains("\"name\":\"" + Separated.MARKER_COLUMN + "\""));
      assertEquals(false, json.contains("\\" + "u2028"));
    }
  }

  static Map<String, ColumnSchema> byName(TableSchema s) {
    return s.getColumns().stream().collect(Collectors.toMap(ColumnSchema::getName, c -> c));
  }

  static String names(TableSchema s) {
    return s.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.joining(","));
  }

  // ---- an entity hierarchy with a mapped superclass in the middle, and a hierarchy root ----

  @Test
  void aMappedSuperclassBetweenTwoEntitiesDoesNotHideTheSubclass() {
    // TierA (entity) <- TierB (mapped superclass) <- TierC (entity): TierC's supertype is TierB, which is not
    // an entity, and the walk to the root has to pass through it. TierC has no @Table of its own, so without
    // the walk the adapter would name its table "TierC" and map a table that does not exist.
    try (SessionFactory own =
        Fixtures.sessionFactory(registry, TierA.class, TierB.class, TierC.class)) {
      UnmappedColumnTypeException e =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, TierC.class)));
      assertEquals("tiers", e.getTable());
      assertEquals("TierC", e.getColumn());
      assertEquals("entity subclass of io.cfq.jpa.fixtures.TierA", e.getSourceType());
    }
  }

  @Test
  void theRootOfAHierarchyWithAMappedSuperclassInTheMiddleIsRefused() {
    try (SessionFactory own =
        Fixtures.sessionFactory(registry, TierA.class, TierB.class, TierC.class)) {
      UnmappedColumnTypeException direct =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, TierA.class)));
      assertEquals("tiers", direct.getTable());
      assertEquals("inheritance hierarchy", direct.getSourceType());
      // the factory overload judges the same set: the root is refused and the subclass is skipped by its marker
      UnmappedColumnTypeException viaFactory =
          assertThrows(UnmappedColumnTypeException.class, () -> CfqJpa.fromEntityManagerFactory(own));
      assertEquals("tiers", viaFactory.getTable());
      assertEquals("TierA", viaFactory.getColumn());
      assertEquals("inheritance hierarchy", viaFactory.getSourceType());
    }
  }

  @Test
  void aMappedSuperclassParentOfARootEntityStillMaps() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Note.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Note.class));
      assertEquals("notes", schema.getName());
      assertEquals("id,body,created_at", names(schema));
      assertEquals(Boolean.FALSE, byName(schema).get("created_at").getNullable());
      assertEquals(List.of("id"), schema.getPrimaryKey());
    }
  }

  @Test
  void aHierarchyRootIsRefusedOnTheMetamodelPathAsOnTheHibernatePath() {
    // Vehicle's real table also holds Truck's payload_kg and a discriminator, so the single-entity entry
    // point refuses the root exactly as fromHibernateMetadata does: the same exception type, table and
    // source type from both paths on one fixture.
    UnmappedColumnTypeException viaMetamodel =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Vehicle.class)));
    UnmappedColumnTypeException viaHibernate =
        assertThrows(
            UnmappedColumnTypeException.class,
            () ->
                CfqJpa.fromHibernateMetadata(Fixtures.metadata(registry, Vehicle.class, Truck.class)));
    assertEquals("inheritance hierarchy", viaMetamodel.getSourceType());
    assertEquals(viaHibernate.getSourceType(), viaMetamodel.getSourceType());
    assertEquals("vehicles", viaMetamodel.getTable());
    assertEquals(viaHibernate.getTable(), viaMetamodel.getTable());
  }

  @Test
  void anInheritanceAnnotationWithNoSubclassIsNotAHierarchy() {
    // Solo carries @Inheritance but nothing extends it: its table holds only its own columns, and the
    // Hibernate path maps it, so the metamodel path does too.
    Metadata md = Fixtures.metadata(registry, Solo.class);
    try (SessionFactory own = md.buildSessionFactory()) {
      assertEquals(
          CfqJpa.toJson(CfqJpa.fromHibernateMetadata(md).get(0)),
          CfqJpa.toJson(CfqJpa.tableSchema(Fixtures.entity(own, Solo.class))));
    }
  }

  // ---- one storage column mapped by more than one attribute ----

  @Test
  void aReadOnlyAliasNeverOwnsItsColumnWhateverTheMetamodelOrder() {
    // getSingularAttributes() is a Set in hash order, which changes between boots. Twenty boots read the
    // same schema: the writable String owns status (STRING, nullable), the key owns id (never nullable),
    // and neither read-only alias ever shows through.
    for (int boot = 0; boot < 20; boot++) {
      try (SessionFactory own = Fixtures.sessionFactory(registry, Aliased.class)) {
        TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Aliased.class));
        assertEquals("id,status", names(schema));
        assertEquals(QsType.STRING, byName(schema).get("status").getQsType());
        assertEquals(Boolean.TRUE, byName(schema).get("status").getNullable());
        assertEquals(Boolean.FALSE, byName(schema).get("id").getNullable());
        assertEquals(List.of("id"), schema.getPrimaryKey());
      }
    }
  }

  /** An attribute that answers only what the owner pick reads: its name, its key flag and its member. */
  static SingularAttribute<?, ?> claimant(String field, boolean key) throws NoSuchFieldException {
    Field member = Claims.class.getDeclaredField(field);
    return (SingularAttribute<?, ?>)
        Proxy.newProxyInstance(
            SingularAttribute.class.getClassLoader(),
            new Class<?>[] {SingularAttribute.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "getName", "toString" -> field;
                  case "isId" -> key;
                  case "getJavaMember" -> member;
                  case "hashCode" -> System.identityHashCode(proxy);
                  case "equals" -> proxy == args[0];
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  /** A mutable list of the stand-in attributes, typed as the owner pick takes it. */
  static List<SingularAttribute<?, ?>> claimants(SingularAttribute<?, ?>... attributes) {
    return new ArrayList<>(Arrays.asList(attributes));
  }

  /** The governing {@code @Column} of a stand-in attribute: the one on its own member, no class-level override. */
  static final Function<SingularAttribute<?, ?>, Column> OWN =
      a -> ((Field) a.getJavaMember()).getAnnotation(Column.class);

  /** The owner pick as production calls it, with the lookup passed explicitly and no overrides entry. */
  static SingularAttribute<?, ?> ownerOf(List<SingularAttribute<?, ?>> claimants) {
    return CfqJpa.columnOwner("claims", "status", claimants, OWN, false);
  }

  @Test
  void theWritableMappingOwnsAColumnInEveryOrder() throws NoSuchFieldException {
    List<SingularAttribute<?, ?>> claimants =
        claimants(claimant("readOnlyA", false), claimant("writableA", false), claimant("readOnlyB", false));
    Random random = new Random(7);
    for (int i = 0; i < 50; i++) {
      Collections.shuffle(claimants, random);
      assertEquals("writableA", ownerOf(claimants).getName());
    }
    // a mapping that is only insertable, or only updatable, is still a writable one
    assertEquals(
        "insertOnly",
        ownerOf(claimants(claimant("readOnlyA", false), claimant("insertOnly", false))).getName());
    assertEquals(
        "updateOnly",
        ownerOf(claimants(claimant("updateOnly", false), claimant("readOnlyA", false))).getName());
  }

  @Test
  void aKeyAttributeOwnsItsColumnOverEvenAWritableAlias() throws NoSuchFieldException {
    assertEquals(
        "readOnlyA",
        ownerOf(claimants(claimant("writableA", false), claimant("readOnlyA", true))).getName());
  }

  @Test
  void twoWritableMappingsOfOneColumnAreRefusedNamingBothAttributes() throws NoSuchFieldException {
    List<List<SingularAttribute<?, ?>>> orders = new ArrayList<>();
    orders.add(claimants(claimant("writableA", false), claimant("writableB", false)));
    orders.add(claimants(claimant("writableB", false), claimant("writableA", false)));
    for (List<SingularAttribute<?, ?>> order : orders) {
      UnmappedColumnTypeException e =
          assertThrows(UnmappedColumnTypeException.class, () -> ownerOf(order));
      assertEquals("claims", e.getTable());
      assertEquals("status", e.getColumn());
      assertEquals(
          "column mapped by more than one writable attribute: writableA, writableB",
          e.getSourceType());
    }
  }

  @Test
  void aColumnMappedOnlyByReadOnlyAttributesIsRefused() throws NoSuchFieldException {
    List<SingularAttribute<?, ?>> both = claimants(claimant("readOnlyB", false), claimant("readOnlyA", false));
    UnmappedColumnTypeException e =
        assertThrows(UnmappedColumnTypeException.class, () -> ownerOf(both));
    assertEquals("column mapped only by read-only attributes: readOnlyA, readOnlyB", e.getSourceType());
  }

  // ---- nullability ----

  @Test
  void anOptionalFalseAttributeAndAColumnlessPrimitiveAreNotNullWhateverTheColumnSays() {
    // @Column(nullable) defaults to true and used to win: label, @Basic(optional = false) with a @Column,
    // read nullable. Hibernate's boot model makes label NOT NULL, and a primitive with no @Column too (bare);
    // a primitive that has a @Column keeps the column's own nullability there (hits stays nullable).
    try (SessionFactory own = Fixtures.sessionFactory(registry, Counter.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Counter.class));
      Map<String, ColumnSchema> cols = byName(schema);
      assertEquals(Boolean.FALSE, cols.get("id").getNullable());
      assertEquals(Boolean.FALSE, cols.get("bare").getNullable());
      assertEquals(Boolean.TRUE, cols.get("hits").getNullable());
      assertEquals(Boolean.FALSE, cols.get("label").getNullable());
      assertEquals(Boolean.TRUE, cols.get("note").getNullable());
      assertEquals(Boolean.TRUE, cols.get("boxed").getNullable());
    }
  }

  // ---- java.util.Date and Calendar stored as a SQL TIME ----

  @Test
  void aTemporalTimeIsRefusedAsATimeOfDayStorageTypeWithTheOverrideAsRemedy() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Temporals.class)) {
      // canonical order visits ends_at before starts_at
      UnmappedColumnTypeException first =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, Temporals.class)));
      assertEquals("temporals", first.getTable());
      assertEquals("ends_at", first.getColumn());
      assertEquals("temporal TIME java.util.Calendar", first.getSourceType());
      UnmappedColumnTypeException second =
          assertThrows(
              UnmappedColumnTypeException.class,
              () ->
                  CfqJpa.tableSchema(
                      Fixtures.entity(own, Temporals.class), Map.of("ends_at", QsType.STRING)));
      assertEquals("starts_at", second.getColumn());
      assertEquals("temporal TIME java.util.Date", second.getSourceType());
      TableSchema schema =
          CfqJpa.tableSchema(
              Fixtures.entity(own, Temporals.class),
              Map.of("ends_at", QsType.STRING, "starts_at", QsType.STRING));
      assertEquals("id,day_d,ends_at,moment_ts,starts_at", names(schema));
      // DATE and TIMESTAMP map as before
      assertEquals(QsType.DATETIME, byName(schema).get("day_d").getQsType());
      assertEquals(QsType.DATETIME, byName(schema).get("moment_ts").getQsType());
    }
  }

  @Test
  void aTemporalTimeOnAGetterNamesTheGettersReturnType() {
    // Property access: the attribute's member is the getter, and Hibernate's metamodel reports the
    // attribute as java.sql.Time, so the message must read the declared type off the method.
    try (SessionFactory own = Fixtures.sessionFactory(registry, GetterTime.class)) {
      UnmappedColumnTypeException refusal =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, GetterTime.class)));
      assertEquals("getter_times", refusal.getTable());
      assertEquals("starts_at", refusal.getColumn());
      assertEquals("temporal TIME java.util.Date", refusal.getSourceType());
    }
  }

  // ---- a class-level @AttributeOverride on an entity or on a mapped superclass ----

  @Test
  void aClassLevelAttributeOverrideNamesTheRealColumn() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Renamed.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Renamed.class));
      assertEquals("renamed", schema.getName());
      assertEquals("note_id,body,made_at", names(schema));
      assertEquals(List.of("note_id"), schema.getPrimaryKey());
      assertEquals(Boolean.FALSE, byName(schema).get("note_id").getNullable());
      // the overriding @Column replaces the superclass member's whole, nullable=false included
      assertEquals(Boolean.TRUE, byName(schema).get("made_at").getNullable());
      // an overrides entry is keyed by the real column, and the superclass's own name is now unknown
      TableSchema typed =
          CfqJpa.tableSchema(Fixtures.entity(own, Renamed.class), Map.of("made_at", QsType.STRING));
      assertEquals(QsType.STRING, byName(typed).get("made_at").getQsType());
      assertThrows(
          IllegalArgumentException.class,
          () -> CfqJpa.tableSchema(Fixtures.entity(own, Renamed.class), Map.of("created_at", QsType.STRING)));
    }
  }

  @Test
  void theNearestClassLevelOverrideWins() {
    // Leaf renames id to leaf_id and its mapped superclass renames id to mid_id: the entity's wins.
    // created_at is renamed by the mapped superclass alone.
    try (SessionFactory own = Fixtures.sessionFactory(registry, Leaf.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Leaf.class));
      assertEquals("leaf_id,body,mid_created", names(schema));
      assertEquals(List.of("leaf_id"), schema.getPrimaryKey());
    }
  }

  @Test
  void anOverrideOfANestedEmbeddableAttributeIsRefusedByName() {
    // Hibernate honors address.city; this path maps no embedded attribute, so it names the override.
    try (SessionFactory own = Fixtures.sessionFactory(registry, Shop.class)) {
      UnmappedColumnTypeException refusal =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, Shop.class)));
      assertEquals("shops", refusal.getTable());
      assertEquals("address.city", refusal.getColumn());
      assertTrue(
          refusal.getSourceType().startsWith("attribute override of a nested embeddable attribute"),
          refusal.getSourceType());
    }
  }

  @Test
  void aClassLevelOverrideOfAnInheritedCollectionIsSkippedNotRefused() {
    // Shelf inherits an element collection from a mapped superclass and carries an override whose head
    // names it. A collection is not a column of this table, so the override is skipped and the entity maps
    // as it did without the override: its own columns only.
    try (SessionFactory own = Fixtures.sessionFactory(registry, Shelf.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Shelf.class));
      assertEquals("shelves", schema.getName());
      assertEquals("id,body", names(schema));
      assertEquals(List.of("id"), schema.getPrimaryKey());
    }
  }

  @Test
  void anOverrideOfTheClassesOwnAttributeGovernsItsColumn() {
    // BadOverrides renames body, an attribute it declares itself, with a class-level override. Hibernate
    // honors it (the override wins over the member's own @Column), so the metamodel path does too.
    try (SessionFactory own = Fixtures.sessionFactory(registry, BadOverrides.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, BadOverrides.class));
      assertEquals("ok_id,created_at,y", names(schema));
      assertEquals(List.of("ok_id"), schema.getPrimaryKey());
    }
  }

  @Test
  void anOverrideThatNamesNoAttributeIsIgnored() {
    // "nope" matches nothing; Hibernate ignores it, so the metamodel path neither refuses nor maps it.
    try (SessionFactory own = Fixtures.sessionFactory(registry, BadOverrides.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, BadOverrides.class));
      assertTrue(!names(schema).contains("x") && !names(schema).contains("nope"), names(schema));
    }
  }

  @Test
  void anOverriddenColumnOfReadOnlyAttributesIsOwnedByTheNameFirstOneAndTwoWritableStayRefused()
      throws NoSuchFieldException {
    for (boolean reversed : List.of(false, true)) {
      List<SingularAttribute<?, ?>> readOnly =
          reversed
              ? claimants(claimant("readOnlyB", false), claimant("readOnlyA", false))
              : claimants(claimant("readOnlyA", false), claimant("readOnlyB", false));
      assertEquals("readOnlyA", CfqJpa.columnOwner("claims", "status", readOnly, OWN, true).getName());
      assertThrows(UnmappedColumnTypeException.class, () -> ownerOf(readOnly));
    }
    List<SingularAttribute<?, ?>> writable =
        claimants(claimant("writableA", false), claimant("writableB", false));
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.columnOwner("claims", "status", writable, OWN, true));
    assertEquals(
        "column mapped by more than one writable attribute: writableA, writableB", e.getSourceType());
  }

  // ---- quoted names ----

  @Test
  void quotingIsHibernatesRuleBothDelimitersAndTheSameKind() {
    // Identifier.isQuoted needs at least three characters between the trimmed ends, so a bare pair is a name.
    for (String quoted : List.of("`a`", "\"a\"", "[a]", "[Order]", " `a` ", "`ab`", "\t[a]\n")) {
      assertTrue(CfqJpa.isQuoted(quoted), quoted);
    }
    for (String plain :
        List.of(
            "a", "", "`", "``", "[]", "\"\"", "`a", "a`", "\"a", "a\"", "[a", "a]", "`a]", "[a`", "\"a`",
            "a`b`", "]a[", " ` ")) {
      assertTrue(!CfqJpa.isQuoted(plain), plain);
    }
  }

  /**
   * Annotated names the trim and quote rules are checked on, against Hibernate's own Identifier. No
   * whitespace-only sample: Hibernate 6.6.4's Identifier.toIdentifier throws on one (see the name helper
   * row). The last sample is padded with U+00A0, which is not whitespace to Character.isWhitespace or to
   * String.trim, so it is a different sample from the padded one before it.
   */
  static final List<String> NAME_SAMPLES =
      List.of(
            "a", "", " status ", "`a`", "\"a\"", "[a]", "[Order]", " `a` ", "`ab`",
            "\t[a]\n", "`", "``", "[]", "\"\"", "`a", "a`", "\"a", "a\"", "[a", "a]", "`a]", "[a`", "\"a`",
            "a`b`", "]a[", " ` ", "`a`b`", "[a]]", "\"a\"\"", " \"ab\" ", "`a b`", "[ ]", "` `", "'a'", "(a)", "`a\"",
            "\"`", " `` ", " [] ", " \"\" ", "a b", "`\t`", "`A`"," `a` ");

  @Test
  void quotingMatchesHibernatesOwnIdentifierOnEverySample() {
    // The rule above is copied from Hibernate; this row asks Hibernate itself (hibernate-core is on the
    // test classpath), so a release that changes the rule fails the build here.
    List<String> mismatches = new ArrayList<>();
    for (String sample : NAME_SAMPLES) {
      Identifier id = Identifier.toIdentifier(sample);
      // Hibernate strips the delimiters of a quoted name, so its text is then shorter than the trimmed
      // input. (Identifier.isQuoted() is not the oracle: in 6.6.4 it also reads true for text such as
      // "a b" or "(a)" that carries no delimiter pair.)
      boolean hibernate = id != null && !id.getText().equals(sample.trim());
      if (hibernate != CfqJpa.isQuoted(sample)) {
        mismatches.add("[" + sample + "] hibernate stripped=" + hibernate);
      }
    }
    assertEquals(List.of(), mismatches);
  }

  @Test
  void theStoredNameMatchesHibernatesOwnIdentifierOnEverySample() {
    // storedName and isQuoted share one trim. Hibernate's text for a sample is the trimmed text with the
    // delimiters of a quoted name stripped, so the stored name, stripped when isQuoted says so, must equal
    // it; a blank sample is absent and falls back to the implicit name.
    List<String> mismatches = new ArrayList<>();
    for (String sample : NAME_SAMPLES) {
      String stored = CfqJpa.storedName(sample, "implicit");
      if (sample.isBlank()) {
        if (!"implicit".equals(stored)) {
          mismatches.add("[" + sample + "] blank but stored=" + stored);
        }
        continue;
      }
      String expected = CfqJpa.isQuoted(stored) ? stored.substring(1, stored.length() - 1) : stored;
      String hibernate = Identifier.toIdentifier(sample).getText();
      if (!hibernate.equals(expected)) {
        mismatches.add("[" + sample + "] hibernate=" + hibernate + " stored=" + stored);
      }
    }
    assertEquals(List.of(), mismatches);
  }

  @Test
  void aNameWhoseStrippedTextStillHoldsADelimiterIsRefusedByHibernateItself() {
    // Hibernate 6.6.4 throws on these at boot, so they have no stored name to compare; this path calls
    // them quoted and refuses them as such.
    for (String sample : List.of("``a``", "[[a]]")) {
      assertThrows(RuntimeException.class, () -> Identifier.toIdentifier(sample), sample);
      assertTrue(CfqJpa.isQuoted(sample), sample);
    }
  }

  // ---- names read from the annotation are trimmed and a blank one is the implicit name ----

  @Test
  void aPaddedColumnNameIsStoredTrimmed() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Padded.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Padded.class));
      assertEquals("id,status", names(schema));
      // an override keyed by the stored name resolves; the padded spelling names no column
      TableSchema overridden =
          CfqJpa.tableSchema(Fixtures.entity(own, Padded.class), Map.of("status", QsType.INTEGER));
      assertEquals(QsType.INTEGER, byName(overridden).get("status").getQsType());
      IllegalArgumentException e =
          assertThrows(
              IllegalArgumentException.class,
              () ->
                  CfqJpa.tableSchema(
                      Fixtures.entity(own, Padded.class), Map.of(" status ", QsType.INTEGER)));
      assertEquals(
          "overrides name columns that are not in table \"padded\":  status ", e.getMessage());
    }
  }

  @Test
  void theNameHelperTrimsAndReadsABlankNameAsAbsent() {
    // Hibernate 6.6.4 cannot boot a blank name (Identifier.toIdentifier throws on it), so the blank rows
    // are on the helper itself: empty and whitespace-only text is absent and the implicit name is used.
    assertEquals("status", CfqJpa.storedName(" status ", "x"));
    assertEquals("status", CfqJpa.storedName("\tstatus\n", "x"));
    assertEquals("a b", CfqJpa.storedName(" a b ", "x"));
    assertEquals("blank", CfqJpa.storedName("   ", "blank"));
    assertEquals("blank", CfqJpa.storedName("", "blank"));
    assertEquals("blank", CfqJpa.storedName("\t\n", "blank"));
    assertEquals("[Order]", CfqJpa.storedName(" [Order] ", "x"));
  }

  @Test
  void aPaddedTableNameIsStoredTrimmed() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, PaddedTable.class)) {
      assertEquals("padded_table", CfqJpa.tableSchema(Fixtures.entity(own, PaddedTable.class)).getName());
    }
  }

  // ---- a metamodel that lists no subtypes cannot show whether an entity heads a hierarchy ----

  /** An entity type that answers only what the table-name and hierarchy checks read, and is not Hibernate's. */
  static EntityType<?> foreignEntity(Class<?> type) {
    return (EntityType<?>)
        Proxy.newProxyInstance(
            EntityType.class.getClassLoader(),
            new Class<?>[] {EntityType.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "getName", "toString" -> type.getSimpleName();
                  case "getJavaType" -> type;
                  case "getSupertype" -> null;
                  case "hashCode" -> System.identityHashCode(proxy);
                  case "equals" -> proxy == args[0];
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  @Test
  void aMetamodelThatListsNoSubtypesIsRefusedNotMappedIncomplete() {
    // Solo carries @Inheritance and Plain does not; on a metamodel that is not Hibernate's neither can be
    // judged, because an unannotated root defaults to SINGLE_TABLE and its subclasses are not listed.
    for (Class<?> type : List.of(Solo.class, Plain.class)) {
      UnmappedColumnTypeException e =
          assertThrows(UnmappedColumnTypeException.class, () -> CfqJpa.tableSchema(foreignEntity(type)));
      assertEquals(type.getSimpleName(), e.getColumn());
      assertTrue(e.getSourceType().startsWith("inheritance hierarchy"), e.getSourceType());
      assertTrue(e.getSourceType().contains("fromEntityManagerFactory"), e.getSourceType());
    }
  }

  @Test
  void aQuotedTableNameIsRefused() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, QuotedTable.class)) {
      UnmappedColumnTypeException e =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, QuotedTable.class)));
      assertEquals("`quoted_items`", e.getTable());
      assertEquals("QuotedTable", e.getColumn());
      assertEquals("quoted name", e.getSourceType());
    }
  }

  @Test
  void aBracketQuotedColumnNameIsRefusedAndNoOverrideRescuesIt() {
    // Hibernate stores [Order] as Order. This path cannot name the stored column from the annotation, so it
    // refuses, before any override is consulted: the key Order is not rescued, and is not reported as unknown.
    try (SessionFactory own = Fixtures.sessionFactory(registry, QuotedColumn.class)) {
      for (Map<String, QsType> overrides : List.of(Map.<String, QsType>of(), Map.of("Order", QsType.STRING))) {
        UnmappedColumnTypeException e =
            assertThrows(
                UnmappedColumnTypeException.class,
                () -> CfqJpa.tableSchema(Fixtures.entity(own, QuotedColumn.class), overrides));
        assertEquals("quoted_columns", e.getTable());
        assertEquals("[Order]", e.getColumn());
        assertEquals("quoted name", e.getSourceType());
      }
    }
  }

  @Test
  void aLoneLeadingBacktickIsPartOfTheNameAndTheOverrideIsKeyedByIt() {
    Metadata md = Fixtures.metadata(registry, LoneTick.class);
    try (SessionFactory own = md.buildSessionFactory()) {
      TableSchema schema =
          CfqJpa.tableSchema(Fixtures.entity(own, LoneTick.class));
      assertEquals("id,`odd", names(schema));
      // the Hibernate path resolves the same stored name
      assertEquals(names(schema), names(CfqJpa.fromHibernateMetadata(md).get(0)));
      assertEquals(
          QsType.DATETIME,
          byName(CfqJpa.tableSchema(Fixtures.entity(own, LoneTick.class), Map.of("`odd", QsType.DATETIME)))
              .get("`odd")
              .getQsType());
      IllegalArgumentException e =
          assertThrows(
              IllegalArgumentException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, LoneTick.class), Map.of("odd", QsType.STRING)));
      assertEquals("overrides name columns that are not in table \"lone_ticks\": odd", e.getMessage());
    }
  }

  // ---- refusal branches: secondary table, association, converters ----

  @Test
  void aSecondaryTableColumnIsRefusedNamingTheTable() {
    UnmappedColumnTypeException e =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.tableSchema(Fixtures.entity(sf, Profile.class)));
    assertEquals("profiles", e.getTable());
    assertEquals("bio", e.getColumn());
    assertEquals("secondary table \"profile_details\"", e.getSourceType());
  }

  @Test
  void aToOneAssociationIsRefused() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Parcel.class, Owner.class)) {
      UnmappedColumnTypeException e =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, Parcel.class)));
      assertEquals("parcels", e.getTable());
      assertEquals("owner", e.getColumn());
      assertEquals("association MANY_TO_ONE", e.getSourceType());
    }
  }

  @Test
  void eachHibernateTypeAnnotationIsRefusedUntilAnOverrideNamesItsColumn() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Tagged.class)) {
      String[][] expected = {
        {"a_code", "jdbc type code 12"},
        {"b_jdbc", "jdbc type org.hibernate.type.descriptor.jdbc.VarcharJdbcType"},
        {"c_type", "type io.cfq.jpa.fixtures.UpperCaseType"},
        {"d_java", "java type org.hibernate.type.descriptor.java.StringJavaType"},
      };
      Map<String, QsType> overrides = new java.util.HashMap<>();
      for (String[] row : expected) {
        Map<String, QsType> current = Map.copyOf(overrides);
        UnmappedColumnTypeException e =
            assertThrows(
                UnmappedColumnTypeException.class,
                () -> CfqJpa.tableSchema(Fixtures.entity(own, Tagged.class), current));
        assertEquals("tagged", e.getTable());
        assertEquals(row[0], e.getColumn());
        assertEquals(row[1], e.getSourceType());
        overrides.put(row[0], QsType.STRING);
      }
      assertEquals(
          "id,a_code,b_jdbc,c_type,d_java",
          names(CfqJpa.tableSchema(Fixtures.entity(own, Tagged.class), overrides)));
    }
  }

  @Test
  void bothMembersOfAConvertsContainerAreRead() {
    // @Converts is the container of the repeated class-level @Convert: armed is the first member, lit the
    // second, and an override on the first leaves the second refused.
    try (SessionFactory own = Fixtures.sessionFactory(registry, Switchboard.class)) {
      UnmappedColumnTypeException first =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, Switchboard.class)));
      assertEquals("armed", first.getColumn());
      assertEquals("converted org.hibernate.type.YesNoConverter", first.getSourceType());
      UnmappedColumnTypeException second =
          assertThrows(
              UnmappedColumnTypeException.class,
              () ->
                  CfqJpa.tableSchema(
                      Fixtures.entity(own, Switchboard.class), Map.of("armed", QsType.STRING)));
      assertEquals("lit", second.getColumn());
      assertEquals("converted org.hibernate.type.YesNoConverter", second.getSourceType());
    }
  }

  @Test
  void disableConversionTurnsAConverterOffOnTheMemberAndOnTheClass() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Plain.class)) {
      TableSchema schema = CfqJpa.tableSchema(Fixtures.entity(own, Plain.class));
      assertEquals("id,armed,quiet", names(schema));
      assertEquals(QsType.BOOLEAN, byName(schema).get("armed").getQsType());
      assertEquals(QsType.BOOLEAN, byName(schema).get("quiet").getQsType());
    }
  }
}
