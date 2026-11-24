// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.cfq.jpa.fixtures.ArchiveOrder;
import io.cfq.jpa.fixtures.Document;
import io.cfq.jpa.fixtures.Fixtures;
import io.cfq.jpa.fixtures.InventoryItem;
import io.cfq.jpa.fixtures.QuotedSchema;
import io.cfq.jpa.fixtures.Routing;
import io.cfq.jpa.fixtures.SalesOrder;
import io.cfq.jpa.fixtures.Tagged;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.hibernate.SessionFactory;
import org.hibernate.boot.Metadata;
import org.hibernate.boot.registry.StandardServiceRegistry;
import org.hibernate.boot.registry.StandardServiceRegistryBuilder;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import software.amazon.constructsforquicksight.core.ColumnSchema;
import software.amazon.constructsforquicksight.core.QsType;
import software.amazon.constructsforquicksight.core.TableSchema;

/**
 * Cross-language parity rows: the one JSON-column rule, the schema-qualified key of the multi-table
 * override maps, and the composite @IdClass key order of the two entry points. Each fixture is booted by
 * its own test, never in the shared set.
 */
class AdapterParityTest {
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
    return Fixtures.metadata(registry, entities);
  }

  static Map<String, QsType> types(TableSchema s) {
    return s.getColumns().stream().collect(Collectors.toMap(ColumnSchema::getName, ColumnSchema::getQsType));
  }

  static List<String> names(TableSchema s) {
    return s.getColumns().stream().map(ColumnSchema::getName).collect(Collectors.toList());
  }

  @Test
  void jsonJdbcTypeIsJsonInHibernatePath() {
    TableSchema s = CfqJpa.fromHibernateMetadata(metadataOf(Document.class)).get(0);
    Map<String, QsType> t = types(s);
    assertEquals(QsType.JSON, t.get("payload"));
    assertEquals(QsType.JSON, t.get("raw"));
    assertEquals(QsType.STRING, t.get("notes_text")); // JSON as columnDefinition text stays STRING
    assertEquals(QsType.INTEGER, t.get("id"));
  }

  @Test
  void jsonJdbcTypeCodeMapsInMetamodelPath() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Document.class)) {
      Map<String, QsType> t = types(CfqJpa.tableSchema(Fixtures.entity(own, Document.class)));
      assertEquals(QsType.JSON, t.get("payload"));
      assertEquals(QsType.JSON, t.get("raw"));
      assertEquals(QsType.STRING, t.get("notes_text"));
      assertEquals(QsType.INTEGER, t.get("id"));
    }
    // Every other jdbc type code stays refused on this path.
    try (SessionFactory own = Fixtures.sessionFactory(registry, Tagged.class)) {
      UnmappedColumnTypeException e =
          assertThrows(
              UnmappedColumnTypeException.class,
              () -> CfqJpa.tableSchema(Fixtures.entity(own, Tagged.class)));
      assertEquals("jdbc type code 12", e.getSourceType());
    }
  }

  @Test
  void overrideKeysAreSchemaQualifiedInHibernatePath() {
    Metadata md = metadataOf(SalesOrder.class, ArchiveOrder.class);
    List<TableSchema> out =
        CfqJpa.fromHibernateMetadata(md, Map.of("sales.orders", Map.of("total", QsType.STRING)));
    assertEquals(2, out.size());
    assertSalesStringArchiveDecimal(out);
    IllegalArgumentException e =
        assertThrows(
            IllegalArgumentException.class,
            () -> CfqJpa.fromHibernateMetadata(md, Map.of("orders", Map.of("total", QsType.STRING))));
    assertEquals("overrides name tables that are not in the model: orders", e.getMessage());
  }

  @Test
  void overrideKeysAreSchemaQualifiedInEntityManagerFactoryOverload() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, SalesOrder.class, ArchiveOrder.class)) {
      List<TableSchema> out =
          CfqJpa.fromEntityManagerFactory(own, Map.of("sales.orders", Map.of("total", QsType.STRING)));
      assertEquals(2, out.size());
      assertSalesStringArchiveDecimal(out);
      IllegalArgumentException e =
          assertThrows(
              IllegalArgumentException.class,
              () -> CfqJpa.fromEntityManagerFactory(own, Map.of("orders", Map.of("total", QsType.STRING))));
      assertEquals("overrides name tables that are not in the model: orders", e.getMessage());
    }
  }

  /**
   * hibernate.globally_quoted_identifiers=true makes Hibernate mark every identifier quoted, an unquoted
   * {@code @Table(schema = "sales")} included: both entry points still accept the table and key it
   * sales.orders, because the refusal reads the annotation's own quoting, not the global setting.
   */
  @Test
  void globallyQuotedIdentifiersKeepTheSchemaKeyOnBothEntryPoints() {
    StandardServiceRegistry quoted =
        Fixtures.builder().applySetting("hibernate.globally_quoted_identifiers", "true").build();
    try {
      Metadata md = Fixtures.metadata(quoted, SalesOrder.class);
      List<TableSchema> viaMetadata =
          CfqJpa.fromHibernateMetadata(md, Map.of("sales.orders", Map.of("total", QsType.STRING)));
      assertEquals(1, viaMetadata.size());
      assertEquals(QsType.STRING, types(byName(viaMetadata, "orders")).get("total"));
      try (SessionFactory own = Fixtures.sessionFactory(quoted, SalesOrder.class)) {
        List<TableSchema> viaFactory =
            CfqJpa.fromEntityManagerFactory(own, Map.of("sales.orders", Map.of("total", QsType.STRING)));
        assertEquals(1, viaFactory.size());
        assertEquals(QsType.STRING, types(byName(viaFactory, "orders")).get("total"));
      }
    } finally {
      StandardServiceRegistryBuilder.destroy(quoted);
    }
  }

  /**
   * hibernate.default_schema=sales with one schema-less table (inventory_items) and one table that names
   * its schema (archive.orders): the schema-less table is keyed sales.inventory_items only, its bare
   * name is refused as an unknown key, and a map naming it under both spellings is refused too.
   */
  @Test
  void defaultSchemaQualifiesTheHibernateKey() {
    StandardServiceRegistry sales =
        Fixtures.builder().applySetting("hibernate.default_schema", "sales").build();
    try {
      Metadata md = Fixtures.metadata(sales, InventoryItem.class, ArchiveOrder.class);
      assertDefaultSchemaOverrideApplied(
          CfqJpa.fromHibernateMetadata(
              md, Map.of("sales.inventory_items", Map.of("id", QsType.STRING))));
      IllegalArgumentException bare =
          assertThrows(
              IllegalArgumentException.class,
              () ->
                  CfqJpa.fromHibernateMetadata(
                      md, Map.of("inventory_items", Map.of("id", QsType.STRING))));
      assertEquals("overrides name tables that are not in the model: inventory_items", bare.getMessage());
      IllegalArgumentException both =
          assertThrows(
              IllegalArgumentException.class,
              () ->
                  CfqJpa.fromHibernateMetadata(
                      md,
                      Map.of(
                          "sales.inventory_items", Map.of("id", QsType.STRING),
                          "inventory_items", Map.of("id", QsType.DECIMAL))));
      assertEquals("overrides name tables that are not in the model: inventory_items", both.getMessage());
      List<TableSchema> archive =
          CfqJpa.fromHibernateMetadata(md, Map.of("archive.orders", Map.of("id", QsType.STRING)));
      assertEquals(QsType.STRING, types(byName(archive, "orders")).get("id"));
      assertEquals(QsType.INTEGER, types(byName(archive, "inventory_items")).get("id"));
      IllegalArgumentException e =
          assertThrows(
              IllegalArgumentException.class,
              () -> CfqJpa.fromHibernateMetadata(md, Map.of("orders", Map.of("id", QsType.STRING))));
      assertEquals("overrides name tables that are not in the model: orders", e.getMessage());
    } finally {
      StandardServiceRegistryBuilder.destroy(sales);
    }
  }

  @Test
  void defaultSchemaQualifiesTheEntityManagerFactoryKey() {
    StandardServiceRegistry sales =
        Fixtures.builder().applySetting("hibernate.default_schema", "sales").build();
    try (SessionFactory own = Fixtures.sessionFactory(sales, InventoryItem.class, ArchiveOrder.class)) {
      assertDefaultSchemaOverrideApplied(
          CfqJpa.fromEntityManagerFactory(
              own, Map.of("sales.inventory_items", Map.of("id", QsType.STRING))));
      IllegalArgumentException bare =
          assertThrows(
              IllegalArgumentException.class,
              () ->
                  CfqJpa.fromEntityManagerFactory(
                      own, Map.of("inventory_items", Map.of("id", QsType.STRING))));
      assertEquals("overrides name tables that are not in the model: inventory_items", bare.getMessage());
      IllegalArgumentException both =
          assertThrows(
              IllegalArgumentException.class,
              () ->
                  CfqJpa.fromEntityManagerFactory(
                      own,
                      Map.of(
                          "sales.inventory_items", Map.of("id", QsType.STRING),
                          "inventory_items", Map.of("id", QsType.DECIMAL))));
      assertEquals("overrides name tables that are not in the model: inventory_items", both.getMessage());
      IllegalArgumentException e =
          assertThrows(
              IllegalArgumentException.class,
              () -> CfqJpa.fromEntityManagerFactory(own, Map.of("orders", Map.of("id", QsType.STRING))));
      assertEquals("overrides name tables that are not in the model: orders", e.getMessage());
    } finally {
      StandardServiceRegistryBuilder.destroy(sales);
    }
  }

  /**
   * A quoted @Table schema is refused the way a quoted table name is, on both multi-table entry points and
   * with the same refusal, so one schema is never keyed two ways (quoted on one path, bare on the other).
   */
  @Test
  void quotedTableSchemaIsRefusedOnBothEntryPoints() {
    UnmappedColumnTypeException hibernate =
        assertThrows(
            UnmappedColumnTypeException.class,
            () -> CfqJpa.fromHibernateMetadata(metadataOf(QuotedSchema.class)));
    try (SessionFactory own = Fixtures.sessionFactory(registry, QuotedSchema.class)) {
      UnmappedColumnTypeException factory =
          assertThrows(
              UnmappedColumnTypeException.class, () -> CfqJpa.fromEntityManagerFactory(own));
      assertEquals("quoted name", factory.getSourceType());
      assertEquals("`archive`", factory.getTable());
      assertEquals("QuotedSchema", factory.getColumn());
      assertEquals(factory.getSourceType(), hibernate.getSourceType());
      assertEquals(factory.getTable(), hibernate.getTable());
      assertEquals(factory.getColumn(), hibernate.getColumn());
      assertEquals(factory.getMessage(), hibernate.getMessage());
    }
  }

  private static final String ORM_XML_SCHEMA_ONLY =
      "<entity-mappings xmlns=\"https://jakarta.ee/xml/ns/persistence/orm\" version=\"3.1\">"
          + "<entity class=\"io.cfq.jpa.fixtures.InventoryItem\"><table name=\"inventory_items\" schema=\"ormonly\"/></entity>"
          + "</entity-mappings>";

  /**
   * A schema named only in orm.xml is a documented gap of the factory path: the boot model carries it, the
   * metamodel path reads annotations alone. So fromHibernateMetadata keys the table ormonly.inventory_items,
   * while fromEntityManagerFactory keys it by its bare name; the cfq-jpa README says so.
   */
  @Test
  void schemaSetOnlyInOrmXmlIsReadByTheMetadataPathAndAGapOnTheFactoryPath() throws IOException {
    Metadata md =
        new org.hibernate.boot.MetadataSources(registry)
            .addAnnotatedClasses(InventoryItem.class)
            .addInputStream(
                new java.io.ByteArrayInputStream(
                    ORM_XML_SCHEMA_ONLY.getBytes(java.nio.charset.StandardCharsets.UTF_8)))
            .buildMetadata();
    List<TableSchema> viaMetadata =
        CfqJpa.fromHibernateMetadata(
            md, Map.of("ormonly.inventory_items", Map.of("id", QsType.STRING)));
    assertEquals(QsType.STRING, types(byName(viaMetadata, "inventory_items")).get("id"));
    assertThrows(
        IllegalArgumentException.class,
        () ->
            CfqJpa.fromHibernateMetadata(
                md, Map.of("inventory_items", Map.of("id", QsType.STRING))));

    try (SessionFactory own = md.buildSessionFactory()) {
      List<TableSchema> viaFactory =
          CfqJpa.fromEntityManagerFactory(
              own, Map.of("inventory_items", Map.of("id", QsType.STRING)));
      assertEquals(QsType.STRING, types(byName(viaFactory, "inventory_items")).get("id"));
      IllegalArgumentException e =
          assertThrows(
              IllegalArgumentException.class,
              () ->
                  CfqJpa.fromEntityManagerFactory(
                      own, Map.of("ormonly.inventory_items", Map.of("id", QsType.STRING))));
      assertEquals(
          "overrides name tables that are not in the model: ormonly.inventory_items", e.getMessage());
    }

    String readme =
        java.nio.file.Files.readString(
            java.nio.file.Path.of(System.getProperty("basedir", "."), "README.md"));
    org.junit.jupiter.api.Assertions.assertTrue(
        readme.contains("orm.xml"), "the README names the orm.xml schema gap of the factory path");
  }

  private static TableSchema byName(List<TableSchema> out, String name) {
    return out.stream().filter(s -> s.getName().equals(name)).findFirst().orElseThrow();
  }

  private static void assertDefaultSchemaOverrideApplied(List<TableSchema> out) {
    assertEquals(2, out.size());
    assertEquals(QsType.STRING, types(byName(out, "inventory_items")).get("id"));
    assertEquals(QsType.INTEGER, types(byName(out, "orders")).get("id"));
  }

  private static void assertSalesStringArchiveDecimal(List<TableSchema> out) {
    for (TableSchema s : out) {
      assertEquals("orders", s.getName());
      String source = s.getProvenance().getSource();
      if (source.endsWith("SalesOrder")) {
        assertEquals(QsType.STRING, types(s).get("total"));
      } else {
        assertEquals(QsType.DECIMAL, types(s).get("total"));
      }
    }
  }

  @Test
  void compositeIdClassKeyMetamodelPathSortsByColumnName() {
    try (SessionFactory own = Fixtures.sessionFactory(registry, Routing.class)) {
      TableSchema s = CfqJpa.tableSchema(Fixtures.entity(own, Routing.class));
      assertEquals(List.of("a_leg", "z_route"), s.getPrimaryKey());
      assertEquals(List.of("a_leg", "z_route", "m_note"), names(s));
    }
  }

  @Test
  void compositeIdClassKeyHibernatePathKeepsBoundOrder() {
    // The measurement of the Hibernate path's id-component order: declared order and attribute-name order
    // both read z_route, a_leg, while a sort by column name reads a_leg, z_route.
    TableSchema s = CfqJpa.fromHibernateMetadata(metadataOf(Routing.class)).get(0);
    assertEquals(List.of("z_route", "a_leg"), s.getPrimaryKey());
    assertEquals(List.of("z_route", "a_leg", "m_note"), names(s));
  }

  @Test
  void compositeIdClassKeyIsTheOneCrossPathDifference() throws IOException {
    ObjectMapper mapper = new ObjectMapper();
    TableSchema hibernate = CfqJpa.fromHibernateMetadata(metadataOf(Routing.class)).get(0);
    TableSchema metamodel;
    try (SessionFactory own = Fixtures.sessionFactory(registry, Routing.class)) {
      metamodel = CfqJpa.tableSchema(Fixtures.entity(own, Routing.class));
    }
    ObjectNode a = (ObjectNode) mapper.readTree(CfqJpa.toJson(hibernate));
    ObjectNode b = (ObjectNode) mapper.readTree(CfqJpa.toJson(metamodel));
    // The two primaryKey arrays are the one difference: they must differ, and nothing else may.
    assertNotEquals(a.get("primaryKey"), b.get("primaryKey"));
    a.remove("primaryKey");
    b.remove("primaryKey");
    sortColumnsByName(a, mapper);
    sortColumnsByName(b, mapper);
    assertEquals(a, b);
    assertEquals(types(hibernate), types(metamodel));
  }

  private static void sortColumnsByName(ObjectNode tree, ObjectMapper mapper) {
    List<JsonNode> columns = new ArrayList<>();
    tree.get("columns").forEach(columns::add);
    columns.sort(Comparator.comparing(c -> c.get("name").asText()));
    ArrayNode sorted = mapper.createArrayNode();
    columns.forEach(sorted::add);
    tree.set("columns", sorted);
  }
}
