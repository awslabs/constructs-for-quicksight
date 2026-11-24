// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import software.amazon.constructsforquicksight.core.ColumnSchema;
import software.amazon.constructsforquicksight.core.QsType;
import software.amazon.constructsforquicksight.core.TableSchema;
import software.amazon.constructsforquicksight.core.TableSchemaProvenance;
import jakarta.persistence.AttributeOverride;
import jakarta.persistence.Basic;
import jakarta.persistence.Column;
import jakarta.persistence.Convert;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.MappedSuperclass;
import jakarta.persistence.Table;
import jakarta.persistence.Temporal;
import jakarta.persistence.TemporalType;
import jakarta.persistence.metamodel.Attribute;
import jakarta.persistence.metamodel.EntityType;
import jakarta.persistence.metamodel.IdentifiableType;
import jakarta.persistence.metamodel.SingularAttribute;
import java.lang.reflect.AnnotatedElement;
import java.lang.reflect.Field;
import java.lang.reflect.Member;
import java.lang.reflect.Method;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import org.hibernate.annotations.Comment;
import org.hibernate.annotations.Formula;
import org.hibernate.annotations.JavaType;
import org.hibernate.annotations.JdbcType;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.Type;
import org.hibernate.boot.Metadata;
import org.hibernate.mapping.BasicValue;
import org.hibernate.mapping.Collection;
import org.hibernate.mapping.Component;
import org.hibernate.mapping.PersistentClass;
import org.hibernate.mapping.Property;
import org.hibernate.mapping.Selectable;
import org.hibernate.mapping.ToOne;
import org.hibernate.mapping.Value;
import org.hibernate.metamodel.mapping.JdbcMapping;
import org.hibernate.metamodel.model.domain.ManagedDomainType;
import org.hibernate.type.SqlTypes;

/**
 * JPA metamodel and Hibernate metadata to constructs-for-quicksight TableSchema.
 *
 * <p>The metamodel path reads what Jakarta Persistence exposes portably: attribute names, Java
 * types, id-ness and optionality, plus the column that governs each attribute (a class-level
 * {@code @AttributeOverride}, else the {@code @Column} on the attribute's own member), under
 * Hibernate's default naming. It refuses what the metamodel cannot describe (embedded attributes,
 * associations, entity subclasses and hierarchy roots, formulas, secondary-table and quoted names,
 * converted attributes, a time-of-day {@code @Temporal}, a column two writable attributes map, an
 * entity whose hierarchy a non-Hibernate metamodel cannot show) rather than guessing column names
 * or types; the Hibernate path reads the resolved names and the JDBC types from the boot model and
 * flattens what this path refuses. Both pick the owner of a column several attributes map by the
 * same rule, and both refuse a time-of-day {@code @Temporal}. A class-level {@code @AttributeOverride} on
 * the entity or on a mapped superclass is honored on the metamodel path as Hibernate honors it: the
 * nearest class wins, whether the attribute is inherited or the class's own, and a name that matches
 * no attribute is ignored. An override of a collection is skipped, since a collection is not a column
 * of this table, and an override of a nested embeddable attribute is refused by name. Neither path
 * builds a SessionFactory.
 */
public final class CfqJpa {
  public static final String ADAPTER = "cfq-jpa";

  private CfqJpa() {}

  public static TableSchema tableSchema(EntityType<?> entity) {
    return tableSchema(entity, Map.of());
  }

  /**
   * @param overrides QuickSight type by STORAGE column name; an entry wins over the type mapping and
   *     over a type refusal of a basic attribute, and it lifts the refusal of a column that only
   *     read-only attributes map. A key that names no column of the table is refused
   *     with IllegalArgumentException before any column is mapped.
   */
  public static TableSchema tableSchema(EntityType<?> entity, Map<String, QsType> overrides) {
    return tableSchema(entity, overrides, true);
  }

  /**
   * @param judgeHierarchy false when the caller has already judged the hierarchy from the whole entity
   *     set (fromEntityManagerFactory), so a metamodel that lists no subtypes is not asked again
   */
  private static TableSchema tableSchema(
      EntityType<?> entity, Map<String, QsType> overrides, boolean judgeHierarchy) {
    EntityType<?> root = rootEntity(entity);
    String table = tableName(root);
    if (root != entity) {
      // the typed marker (isEntitySubclass) is what fromEntityManagerFactory skips on, never the text;
      // the name is the hierarchy's root entity, even when a mapped superclass sits between the two
      throw UnmappedColumnTypeException.entitySubclass(
          table, entity.getName(), root.getJavaType().getName());
    }
    if (judgeHierarchy) {
      refuseHierarchyRoot(table, entity);
    }

    Class<?> entityClass = entity.getJavaType();
    // The @Column that governs an attribute: a class-level @AttributeOverride on the entity or on a mapped
    // superclass between the attribute and the entity, else the member's own @Column.
    Function<SingularAttribute<?, ?>, Column> governing = a -> columnOf(entityClass, a);
    List<SingularAttribute<?, ?>> attributes = new ArrayList<>();
    attributes.addAll(entity.getSingularAttributes());

    Map<String, List<SingularAttribute<?, ?>>> claims = new LinkedHashMap<>();
    List<UnmappedColumnTypeException> deferred =
        new ArrayList<>(nestedOverrideRefusals(table, entityClass, entity.getAttributes()));
    for (SingularAttribute<?, ?> a : attributes) {
      // getSingularAttributes() is a Set with hash order: a refusal raised here (formula, secondary table,
      // quoted name) is collected, and the canonical-first one is thrown after the loop, so the column the
      // message names is the same on every run.
      try {
        claims.computeIfAbsent(columnName(table, a, governing.apply(a)), k -> new ArrayList<>()).add(a);
      } catch (UnmappedColumnTypeException refusal) {
        deferred.add(refusal);
      }
    }
    // A storage column can be mapped by more than one attribute (a read-only alias of a key or of a
    // writable column); the owner is picked by a fixed rule, never by the Set's order. A column that only
    // read-only attributes map is refused unless the overrides map names it: the override settles its type.
    Map<String, SingularAttribute<?, ?>> byColumn = new LinkedHashMap<>();
    List<String> primaryKey = new ArrayList<>();
    for (Map.Entry<String, List<SingularAttribute<?, ?>>> claim : claims.entrySet()) {
      try {
        SingularAttribute<?, ?> owner =
            columnOwner(
                table, claim.getKey(), claim.getValue(), governing, overrides.containsKey(claim.getKey()));
        byColumn.put(claim.getKey(), owner);
        if (owner.isId()) {
          primaryKey.add(claim.getKey());
        }
      } catch (UnmappedColumnTypeException refusal) {
        deferred.add(refusal);
      }
    }
    throwCanonicalFirst(deferred);
    primaryKey.sort(String::compareTo); // the metamodel exposes no key order (a Set), so a composite key is canonical here
    refuseUnknownOverrides(table, byColumn.keySet(), overrides);

    List<ColumnSchema> columns = new ArrayList<>();
    for (String column : ColumnOrder.canonical(byColumn.keySet(), primaryKey)) {
      SingularAttribute<?, ?> a = byColumn.get(column);
      refuseNonBasic(table, column, a); // before the override lookup: an override cannot invent a column
      QsType type =
          overrides.containsKey(column) ? overrides.get(column) : basicType(entity, table, column, a, governing);
      ColumnSchema.Builder b =
          ColumnSchema.builder()
              .name(column)
              .qsType(type)
              .nullable(columnNullable(governing, a, claims.get(column)));
      description(a, claims.get(column), governing).ifPresent(b::description);
      columns.add(b.build());
    }

    return TableSchema.builder()
        .name(table)
        .columns(columns)
        .primaryKey(primaryKey)
        .provenance(
            TableSchemaProvenance.builder()
                .adapter(ADAPTER)
                .source(entity.getJavaType().getName())
                .build())
        .build();
  }

  public static String toJson(TableSchema schema) {
    return TableSchemaJson.write(schema);
  }

  public static List<TableSchema> fromHibernateMetadata(Metadata metadata) {
    return fromHibernateMetadata(metadata, Map.of());
  }

  /**
   * One TableSchema per entity binding, sorted by table name, read from the BOOT model the caller built
   * and nothing else: table and column names are the unquoted physical names Hibernate's binder resolved
   * (naming strategy applied, quoting stripped, @AttributeOverride and @Column(table) honored), types are
   * the JDBC Java types of the resolved mappings. No SessionFactory is built: a build on the caller's
   * registry would run hbm2ddl under create or create-drop and drop the caller's tables.
   *
   * @param overridesByTable QuickSight type by table key then STORAGE column name; the table key is
   *     {@code schema.table} when the table names a schema (the {@code hibernate.default_schema} setting
   *     of the registry when the table names none), else the UNQUOTED physical table name; a table with an
   *     effective schema has no bare alias, and a bare name or a second spelling of it is refused as an
   *     unknown table; an
   *     entry wins over the mapping and over a type refusal of a basic column, and it lifts the refusal
   *     of a column that only read-only properties map. It cannot rescue an
   *     association, a formula, a secondary-table column or an entity in an inheritance hierarchy,
   *     which are refused before any type is looked at. A column key that names no column of its table
   *     is refused with IllegalArgumentException before any column is mapped, behind any type refusal
   *     of the walk; an outer key that names no table of the model is refused with
   *     "overrides name tables that are not in the model", thrown before any table is read, so it wins
   *     over every other refusal.
   */
  public static List<TableSchema> fromHibernateMetadata(
      Metadata metadata, Map<String, Map<String, QsType>> overridesByTable) {
    // getEntityBindings() is hash-ordered: visit the bindings sorted by (table, entity name) and collect the
    // refusals, so the one thrown is the canonical-first and the same on every run.
    List<PersistentClass> bindings = new ArrayList<>(metadata.getEntityBindings());
    bindings.sort(
        Comparator.comparing((PersistentClass pc) -> pc.getTable().getName(), String::compareTo)
            .thenComparing(PersistentClass::getEntityName, String::compareTo));
    List<TableSchema> out = new ArrayList<>();
    List<UnmappedColumnTypeException> deferred = new ArrayList<>();
    List<IllegalArgumentException> unknownKeys = new ArrayList<>();
    Set<String> tables = new java.util.HashSet<>();
    String defaultSchema = hibernateDefaultSchema(metadata);
    boolean globalQuoting = globallyQuoted(metadata);
    for (PersistentClass pc : bindings) {
      tables.add(tableKey(pc.getTable().getSchema(), pc.getTable().getName(), defaultSchema));
    }
    refuseUnknownTables(tables, overridesByTable); // thrown BEFORE any table is read
    for (PersistentClass pc : bindings) {
      String table = pc.getTable().getName(); // the unquoted physical name (Table.getName() carries no quoting)
      try {
        if (!globalQuoting) {
          refuseQuotedSchema(pc);
        }
        out.add(
            fromPersistentClass(
                pc,
                table,
                overridesFor(overridesByTable, tableKey(pc.getTable().getSchema(), table, defaultSchema))));
      } catch (UnmappedColumnTypeException refusal) {
        deferred.add(refusal);
      } catch (IllegalArgumentException unknownKey) {
        unknownKeys.add(unknownKey); // an unknown override key is collected too, never thrown mid-walk
      }
    }
    throwCanonicalFirst(deferred); // a type refusal wins over an unknown key
    throwFirstUnknownKey(unknownKeys);
    return out; // already in (table, entity name) order
  }

  /** The unknown-key refusals of a walk, thrown only when no type refusal was collected: the first in walk order. */
  static void throwFirstUnknownKey(List<IllegalArgumentException> unknownKeys) {
    if (!unknownKeys.isEmpty()) {
      throw unknownKeys.get(0);
    }
  }

  /**
   * An OUTER overridesByTable key that names no table of the model is refused, never ignored, with the ONE text
   * every language uses: {@code overrides name tables that are not in the model: <keys>}, every unknown key
   * comma-separated in UTF-16 code-unit order ({@code String.compareTo}'s order; a Map has no insertion order).
   * It is THROWN at once, from the entry point and BEFORE any table is read, so it wins over a type refusal and
   * over an inner unknown-column refusal alike (the inner column refusals and the type refusals stay collected
   * behind the walk).
   */
  static void refuseUnknownTables(Set<String> tables, Map<String, Map<String, QsType>> overridesByTable) {
    List<String> unknown = new ArrayList<>();
    for (String key : overridesByTable.keySet()) {
      if (!tables.contains(key)) {
        unknown.add(key);
      }
    }
    if (!unknown.isEmpty()) {
      unknown.sort(String::compareTo);
      throw new IllegalArgumentException("overrides name tables that are not in the model: " + String.join(", ", unknown));
    }
  }

  /**
   * The overload for a factory the caller ALREADY holds (a SessionFactory is an
   * EntityManagerFactory) is read through its JPA metamodel, one TableSchema per entity type through the
   * metamodel path, sorted by (table name, entity name). Nothing is built. It carries every limit of the
   * metamodel path (default naming only; embedded, association and converted attributes refused); a caller
   * who wants the boot model's reach keeps its Metadata and calls fromHibernateMetadata. A factory holds every
   * entity of the persistence unit, so a hierarchy is judged as the Hibernate path judges it: a root that has
   * a subclass in the set is REFUSED with "inheritance hierarchy", and the @Inheritance subclass itself is
   * SKIPPED by the typed marker isEntitySubclass() (its own refusal is stated when that entity is asked for
   * directly); every other refusal is collected and the canonical-first one is thrown after the walk, an
   * unknown override key behind every type refusal. Because the whole set is judged here, this is also the
   * entry point for a provider whose metamodel lists no subtypes: tableSchema on a single entity of such a
   * metamodel is refused (it cannot tell whether the entity heads a hierarchy), and this method maps it.
   */
  public static List<TableSchema> fromEntityManagerFactory(EntityManagerFactory emf) {
    return fromEntityManagerFactory(emf, Map.of());
  }

  public static List<TableSchema> fromEntityManagerFactory(
      EntityManagerFactory emf, Map<String, Map<String, QsType>> overridesByTable) {
    List<EntityType<?>> entities = new ArrayList<>(emf.getMetamodel().getEntities());
    // The comparator must not throw: rawTableName reads the annotation and refuses nothing (a quoted name is
    // refused by tableName() inside the try below and collected like any other refusal).
    entities.sort(
        Comparator.comparing((EntityType<?> e) -> rawTableName(rootEntity(e)), String::compareTo)
            .thenComparing(EntityType::getName, String::compareTo));
    Set<EntityType<?>> rootsWithSubclasses = new java.util.HashSet<>();
    for (EntityType<?> entity : entities) {
      EntityType<?> top = rootEntity(entity);
      if (top != entity) {
        rootsWithSubclasses.add(top); // the factory shows the whole set, so the root is judged by it
      }
    }
    List<TableSchema> out = new ArrayList<>();
    List<UnmappedColumnTypeException> deferred = new ArrayList<>();
    List<IllegalArgumentException> unknownKeys = new ArrayList<>();
    Set<String> tables = new java.util.HashSet<>();
    String defaultSchema = factoryDefaultSchema(emf);
    for (EntityType<?> entity : entities) {
      EntityType<?> top = rootEntity(entity);
      tables.add(tableKey(rawTableSchema(top), rawTableName(top), defaultSchema)); // the comparator's non-throwing read; a quoted name is refused in the walk
    }
    refuseUnknownTables(tables, overridesByTable); // thrown BEFORE any table is read
    for (EntityType<?> entity : entities) {
      try {
        String table = tableName(rootEntity(entity)); // inside the try: a quoted name is a collected refusal
        if (rootsWithSubclasses.contains(entity)) {
          throw new UnmappedColumnTypeException(table, entity.getName(), "inheritance hierarchy");
        }
        // the set was judged above, so a metamodel that lists no subtypes is not asked about this entity again
        String key = tableKey(rawTableSchema(rootEntity(entity)), table, defaultSchema);
        out.add(tableSchema(entity, overridesFor(overridesByTable, key), false));
      } catch (UnmappedColumnTypeException refusal) {
        if (refusal.isEntitySubclass()) {
          continue; // the hierarchy is refused by its root above; the subclass's refusal is for a direct tableSchema(subclass)
        }
        deferred.add(refusal);
      } catch (IllegalArgumentException unknownKey) {
        unknownKeys.add(unknownKey); // collected too
      }
    }
    throwCanonicalFirst(deferred); // a type refusal wins over an unknown key
    throwFirstUnknownKey(unknownKeys);
    return out; // already in (table, entity name) order
  }

  /**
   * One resolved column: its storage name, the boot column (nullability, comment, sql type), the value,
   * the dotted property path that claims it and whether that property is part of the identifier.
   */
  private record BoundColumn(
      String name,
      org.hibernate.mapping.Column column,
      Property property,
      BasicValue value,
      String path,
      boolean key) {}

  private static TableSchema fromPersistentClass(
      PersistentClass pc, String table, Map<String, QsType> overrides) {
    if (pc.getSuperclass() != null || pc.hasSubclasses()) {
      throw new UnmappedColumnTypeException(table, pc.getEntityName(), "inheritance hierarchy");
    }

    // A storage column can be claimed by more than one property (a read-only alias of a key or of a
    // writable column); the owner is picked by the rule the metamodel path uses, never by visit order.
    Map<String, List<BoundColumn>> claims = new LinkedHashMap<>();
    List<UnmappedColumnTypeException> deferred = new ArrayList<>();
    if (pc.hasIdentifierProperty()) {
      visit(pc, table, "", true, pc.getIdentifierProperty(), claims, deferred);
    } else if (pc.getIdentifier() instanceof Component idComponent) {
      for (Property p : idComponent.getProperties()) {
        visit(pc, table, "", true, p, claims, deferred);
      }
    }
    for (Property p : pc.getPropertyClosure()) {
      visit(pc, table, "", false, p, claims, deferred);
    }
    Map<String, BoundColumn> byColumn = new LinkedHashMap<>();
    for (Map.Entry<String, List<BoundColumn>> claim : claims.entrySet()) {
      try {
        byColumn.put(
            claim.getKey(),
            boundOwner(table, claim.getKey(), claim.getValue(), overrides.containsKey(claim.getKey())));
      } catch (UnmappedColumnTypeException refusal) {
        deferred.add(refusal);
      }
    }
    throwCanonicalFirst(deferred); // the walk's refusals, the canonical-first one named
    List<String> primaryKey = new ArrayList<>();
    for (org.hibernate.mapping.Column c : pc.getIdentifier().getColumns()) {
      primaryKey.add(c.getName());
    }
    refuseUnknownOverrides(table, byColumn.keySet(), overrides);

    List<ColumnSchema> columns = new ArrayList<>();
    for (String name : ColumnOrder.canonical(byColumn.keySet(), primaryKey)) {
      BoundColumn bc = byColumn.get(name);
      QsType type = overrides.containsKey(name) ? overrides.get(name) : storageType(table, name, bc);
      ColumnSchema.Builder b =
          ColumnSchema.builder().name(name).qsType(type).nullable(boundNullable(bc, claims.get(name)));
      boundDescription(bc, claims.get(name)).ifPresent(b::description);
      columns.add(b.build());
    }

    return TableSchema.builder()
        .name(table)
        .columns(columns)
        .primaryKey(primaryKey)
        .provenance(TableSchemaProvenance.builder().adapter(ADAPTER).source(pc.getClassName()).build())
        .build();
  }

  /**
   * Visits one boot property under its dotted path and records the storage name the binder resolved (the
   * boot Column's unquoted physical name). A refusal is collected, not thrown, so the canonical-first one
   * is the one the caller names.
   */
  private static void visit(
      PersistentClass pc,
      String table,
      String prefix,
      boolean key,
      Property p,
      Map<String, List<BoundColumn>> claims,
      List<UnmappedColumnTypeException> deferred) {
    if (p.isSynthetic()) {
      return;
    }
    String path = prefix + p.getName();
    Value v = p.getValue();
    if (v instanceof Component component) {
      for (Property sub : component.getProperties()) {
        visit(pc, table, path + ".", key, sub, claims, deferred);
      }
      return;
    }
    if (v instanceof Collection) {
      return;
    }
    try {
      if (v instanceof ToOne) {
        throw new UnmappedColumnTypeException(
            table, path, "association " + v.getType().getReturnedClass().getName());
      }
      for (Selectable selectable : v.getSelectables()) {
        if (selectable.isFormula()) {
          throw new UnmappedColumnTypeException(table, path, "formula"); // a SQL expression, not a column
        }
      }
      if (v.getTable() != null && v.getTable() != pc.getTable()) {
        // a @Column(table) or @SecondaryTable column: not a column of this table
        throw new UnmappedColumnTypeException(
            table, path, "secondary table \"" + v.getTable().getName() + "\"");
      }
      List<org.hibernate.mapping.Column> cols = p.getColumns();
      if (cols.size() != 1) {
        throw new UnmappedColumnTypeException(table, path, "value spanning " + cols.size() + " columns");
      }
      BasicValue basic = v instanceof BasicValue bv ? bv : null;
      String name = cols.get(0).getName(); // the unquoted physical column name
      List<BoundColumn> claimants = claims.computeIfAbsent(name, k -> new ArrayList<>());
      for (BoundColumn seen : claimants) {
        if (seen.property() == p) {
          return; // the same property reached twice (an identifier also listed with the properties)
        }
      }
      claimants.add(new BoundColumn(name, cols.get(0), p, basic, path, key));
    } catch (UnmappedColumnTypeException refusal) {
      deferred.add(refusal);
    }
  }

  /**
   * The Hibernate path's owner pick, the same rule as {@link #columnOwner}: an identifier property owns the
   * column over any alias; otherwise the single property that is insertable or updatable owns it. Hibernate
   * rejects two writable mappings of one column when a SessionFactory is built (Metadata.validate()), and
   * this path never builds one, so it can reach both refusals: a column mapped by two writable properties,
   * which has no remedy, and a column mapped by several read-only properties, which an overrides entry for
   * that column lifts: the name-first property stands for the column, and boundNullable reads all of them.
   */
  private static BoundColumn boundOwner(
      String table, String column, List<BoundColumn> claimants, boolean overridden) {
    if (claimants.size() == 1) {
      return claimants.get(0);
    }
    List<BoundColumn> keys = new ArrayList<>();
    for (BoundColumn bc : claimants) {
      if (bc.key()) {
        keys.add(bc);
      }
    }
    if (keys.size() == 1) {
      return keys.get(0);
    }
    List<BoundColumn> candidates = keys.isEmpty() ? claimants : keys;
    List<BoundColumn> writable = new ArrayList<>();
    for (BoundColumn bc : candidates) {
      if (bc.property().isInsertable() || bc.property().isUpdateable()) {
        writable.add(bc);
      }
    }
    if (writable.size() == 1) {
      return writable.get(0);
    }
    if (writable.isEmpty() && overridden) {
      return candidates.stream()
          .min(Comparator.comparing(BoundColumn::path, String::compareTo))
          .orElseThrow();
    }
    List<String> names = new ArrayList<>();
    for (BoundColumn bc : candidates) {
      names.add(bc.path());
    }
    throw ownerRefusal(table, column, names, writable.isEmpty());
  }

  /**
   * The column's nullability. A column that only read-only properties map and an override settled (see
   * boundOwner) is NOT NULL only when every one of them says so; otherwise it is the owner's own flag.
   */
  private static boolean boundNullable(BoundColumn owner, List<BoundColumn> claimants) {
    if (settledByOverride(owner, claimants)) {
      for (BoundColumn bc : claimants) {
        if (bc.column().isNullable()) {
          return true;
        }
      }
      return false;
    }
    return owner.column().isNullable();
  }

  /**
   * The column's description. When an overrides entry lifted the read-only refusal (see boundOwner) and the
   * claimants' comments differ, none of them is more the column's description than another, so there is none;
   * equal comments (or a single claimant) keep the owner's.
   */
  private static Optional<String> boundDescription(BoundColumn owner, List<BoundColumn> claimants) {
    String own = owner.column().getComment();
    if (settledByOverride(owner, claimants)) {
      for (BoundColumn bc : claimants) {
        if (!Objects.toString(bc.column().getComment(), "").equals(Objects.toString(own, ""))) {
          return Optional.empty();
        }
      }
    }
    return own == null || own.isEmpty() ? Optional.empty() : Optional.of(own);
  }

  /** Several claimants, none a key, and the owner writes nothing: the case an overrides entry settled. */
  private static boolean settledByOverride(BoundColumn owner, List<BoundColumn> claimants) {
    boolean writes = owner.property().isInsertable() || owner.property().isUpdateable();
    return claimants.size() > 1 && !owner.key() && !writes;
  }

  /** The one refusal text both paths use for a column no single attribute can own. */
  private static UnmappedColumnTypeException ownerRefusal(
      String table, String column, List<String> names, boolean readOnlyOnly) {
    List<String> sorted = new ArrayList<>(names);
    sorted.sort(String::compareTo);
    return new UnmappedColumnTypeException(
        table,
        column,
        (readOnlyOnly
                ? "column mapped only by read-only attributes: "
                : "column mapped by more than one writable attribute: ")
            + String.join(", ", sorted));
  }

  /**
   * The STORAGE type: for a BasicValue the Java type of what is written to JDBC, after any
   * AttributeConverter, enum style or UUID preference has been applied, so one read covers a converted
   * enum (String), a NumericBooleanConverter boolean (Integer), a YesNoConverter boolean (Character,
   * refused), an auto-applied converter and a UUID (UUID or String, both STRING). An enum has no converter
   * in Hibernate 6.2+ and arrives as the enum class itself, so it is decided from the resolved JdbcType.
   * Otherwise the property type's returned class.
   */
  private static QsType storageType(String table, String column, BoundColumn bc) {
    String sqlType = bc.column().getSqlType(); // the columnDefinition text when one was given, else null
    DdlFamily family = ddlFamily(sqlType); // the anchored word-prefix rule
    if (family == DdlFamily.UUID) {
      return QsType.STRING; // the first DDL family read: the UUID exception
    }
    if (family == DdlFamily.TIME_OF_DAY) {
      // the second: a time-of-day storage type, refused until a measurement record exists
      throw new UnmappedColumnTypeException(table, column, sqlType);
    }
    if (family == DdlFamily.UNSIGNED_64) {
      // the third: an unsigned 64-bit storage type, which overflows the signed 64-bit INTEGER
      throw new UnmappedColumnTypeException(table, column, sqlType);
    }
    if (family == DdlFamily.SERIAL) {
      // the fourth: judged by the dialect hint; the boot Column carries none and this path reads
      // none, so the fail-closed side is the refusal, with the overrides map as the remedy
      throw new UnmappedColumnTypeException(table, column, sqlType);
    }
    if (bc.value() == null) {
      Class<?> returned = bc.property().getType().getReturnedClass();
      return JavaTypeMap.map(returned)
          .orElseThrow(() -> new UnmappedColumnTypeException(table, column, returned.getTypeName()));
    }
    JdbcMapping mapping = bc.value().resolve().getJdbcMapping();
    // A mapping Hibernate resolved to its JSON JDBC type is a column the ORM itself types as JSON, whatever the
    // Java type is (a Map, a String, an embeddable): the one rule of every adapter. JSON spelled only as
    // columnDefinition text on a String stays STRING.
    if (mapping.getJdbcType().getDefaultSqlTypeCode() == SqlTypes.JSON
        || mapping.getJdbcType().getJdbcTypeCode() == SqlTypes.JSON) {
      return QsType.JSON;
    }
    Class<?> storage = mapping.getJdbcJavaType().getJavaTypeClass();
    if (storage.isEnum()) {
      // how the enum is stored: TINYINT/SMALLINT/INTEGER or VARCHAR/enum. Named in full: the simple name
      // JdbcType is the imported Hibernate annotation.
      org.hibernate.type.descriptor.jdbc.JdbcType jdbcType = mapping.getJdbcType();
      if (jdbcType.isInteger()) {
        return QsType.INTEGER;
      }
      if (jdbcType.isString()) {
        return QsType.STRING;
      }
      throw new UnmappedColumnTypeException(
          table, column, storage.getTypeName() + " (jdbc type " + jdbcType.getFriendlyName() + ")");
    }
    QsType mapped =
        JavaTypeMap.map(storage)
            .orElseThrow(() -> new UnmappedColumnTypeException(table, column, storage.getTypeName()));
    // A time of day is judged by the resolved JDBC type, which covers every way to a TIME column:
    // @Temporal(TIME) on a Date (Hibernate resolves it to java.sql.Time, which the type table already
    // refuses above), and @JdbcTypeCode or @JdbcType on a Java type the table maps, such as a
    // LocalDateTime or a Date, where the Java type alone would read as DATETIME.
    org.hibernate.type.descriptor.jdbc.JdbcType jdbcType = mapping.getJdbcType();
    int code = jdbcType.getDefaultSqlTypeCode();
    if (code == Types.TIME || code == Types.TIME_WITH_TIMEZONE || code == SqlTypes.TIME_UTC) {
      throw new UnmappedColumnTypeException(
          table, column, storage.getTypeName() + " (jdbc type " + jdbcType.getFriendlyName() + ")");
    }
    return mapped;
  }

  /**
   * The topmost entity of the hierarchy. The walk goes through every supertype and keeps the last
   * EntityType it meets: Hibernate sets the nearest mapped superclass as an entity's supertype first, so
   * a @MappedSuperclass between two entities must not stop it.
   */
  private static EntityType<?> rootEntity(EntityType<?> entity) {
    EntityType<?> root = entity;
    for (IdentifiableType<?> t = entity.getSupertype(); t != null; t = t.getSupertype()) {
      if (t instanceof EntityType<?> e) {
        root = e;
      }
    }
    return root;
  }

  /**
   * Refuses an entity that heads a hierarchy, because its table also holds the subclasses' columns and a
   * discriminator. Hibernate's domain type lists its subtypes, which is what the Hibernate path's own check
   * (hasSubclasses) reads. The JPA metamodel lists none, and no annotation settles it: an @Inheritance
   * annotation is optional on a root (SINGLE_TABLE is the default) and can sit on a class nothing extends.
   * So on a metamodel that is not Hibernate's the entity cannot be judged, and mapping it could return an
   * incomplete table; it is refused instead, naming fromEntityManagerFactory, which sees every entity.
   */
  private static void refuseHierarchyRoot(String table, EntityType<?> entity) {
    if (entity instanceof ManagedDomainType<?> managed) {
      if (!managed.getSubTypes().isEmpty()) {
        throw new UnmappedColumnTypeException(table, entity.getName(), "inheritance hierarchy");
      }
      return;
    }
    throw new UnmappedColumnTypeException(
        table,
        entity.getName(),
        "inheritance hierarchy that this metamodel cannot judge (it lists no subtypes);"
            + " use fromEntityManagerFactory, which sees every entity");
  }

  /**
   * Picks the one attribute that owns a storage column several attributes map. A primary-key attribute
   * owns it over any other attribute, a writable one included. Otherwise the single writable mapping
   * (insertable or updatable) owns it, and the read-only ones are its aliases. Two writable mappings are
   * refused naming the attributes. So are several attributes that are all read-only, unless the caller's
   * overrides map names the column ({@code overridden}): then the name-first of them stands for the column
   * and the override supplies the type. (One read-only attribute alone has no choice to make and maps.)
   * Whether an attribute writes is read from {@code governing}, the {@code @Column} that governs it (a
   * class-level override may replace the member's own). The answer never depends on the metamodel's hash
   * order. The Hibernate path applies the same rule in boundOwner.
   */
  static SingularAttribute<?, ?> columnOwner(
      String table,
      String column,
      List<SingularAttribute<?, ?>> claimants,
      Function<SingularAttribute<?, ?>, Column> governing,
      boolean overridden) {
    if (claimants.size() == 1) {
      return claimants.get(0);
    }
    List<SingularAttribute<?, ?>> keys = new ArrayList<>();
    for (SingularAttribute<?, ?> a : claimants) {
      if (a.isId()) {
        keys.add(a);
      }
    }
    if (keys.size() == 1) {
      return keys.get(0);
    }
    List<SingularAttribute<?, ?>> candidates = keys.isEmpty() ? claimants : keys;
    List<SingularAttribute<?, ?>> writable = new ArrayList<>();
    for (SingularAttribute<?, ?> a : candidates) {
      if (writes(governing.apply(a))) {
        writable.add(a);
      }
    }
    if (writable.size() == 1) {
      return writable.get(0);
    }
    if (writable.isEmpty() && overridden) {
      return candidates.stream()
          .min(Comparator.comparing((SingularAttribute<?, ?> x) -> x.getName(), String::compareTo))
          .orElseThrow();
    }
    List<String> names = new ArrayList<>();
    for (SingularAttribute<?, ?> a : candidates) {
      names.add(a.getName());
    }
    throw ownerRefusal(table, column, names, writable.isEmpty());
  }

  /**
   * The Hibernate path's read of a quoted schema, the same refusal the metamodel path makes: the boot Table
   * keeps only the unquoted schema text, so the quoting is read from the table's qualified name, and the
   * refusal names the schema in backticks like the annotation text the other path refuses. Under
   * hibernate.globally_quoted_identifiers every identifier reads quoted, so the model cannot tell an annotated
   * quote from the global setting and the caller skips this check; the factory path, which reads the
   * annotation text, then still refuses a schema annotated with quotes.
   */
  private static void refuseQuotedSchema(PersistentClass pc) {
    org.hibernate.boot.model.relational.QualifiedTableName qualified = pc.getTable().getQualifiedTableName();
    org.hibernate.boot.model.naming.Identifier schema = qualified == null ? null : qualified.getSchemaName();
    if (schema != null && schema.isQuoted()) {
      throw new UnmappedColumnTypeException("`" + schema.getText() + "`", pc.getJpaEntityName(), "quoted name");
    }
  }

  /** @Table is not @Inherited, so the annotation is read on the root entity's class, never a subclass's. */
  private static String tableName(EntityType<?> root) {
    String schema = rawTableSchema(root);
    if (isQuoted(schema)) {
      throw new UnmappedColumnTypeException(schema, root.getName(), "quoted name");
    }
    String name = rawTableName(root);
    if (isQuoted(name)) {
      throw new UnmappedColumnTypeException(name, root.getName(), "quoted name");
    }
    return name;
  }

  /**
   * The one key under which a table is named in the overridesByTable maps of both multi-table entry points:
   * schema.table when the effective schema is named (the table's own, else the default schema when one is
   * set), else the bare table name, which names only a table with no schema at all. A table in the default
   * schema has no bare alias, so a map that names it by its bare name, or under both spellings, is refused as
   * an unknown key. This is the key space the Python adapter and the .NET adapter use; the wire TableSchema
   * name stays the bare table name. The catalog is never part of the key.
   */
  static String tableKey(String schema, String table, String defaultSchema) {
    boolean hasDefault = defaultSchema != null && !defaultSchema.isBlank();
    String effective = schema == null || schema.isBlank() ? (hasDefault ? defaultSchema : "") : schema;
    return effective.isEmpty() ? table : effective + "." + table;
  }

  /** The overrides the caller's map holds for the table's one key; empty when it holds none. */
  static Map<String, QsType> overridesFor(Map<String, Map<String, QsType>> overridesByTable, String key) {
    return overridesByTable.getOrDefault(key, Map.of());
  }

  /** The schema Hibernate resolved for hibernate.default_schema on the boot model; empty when none is set. */
  private static String hibernateDefaultSchema(Metadata metadata) {
    // Neither the boot Table nor the default namespace's physical name carried the default schema in the
    // measured run, so the setting the registry holds is read, the same property the factory reports on the
    // other entry point.
    Object value = hibernateSetting(metadata, "hibernate.default_schema");
    return value == null ? "" : value.toString().trim();
  }

  /**
   * True when hibernate.globally_quoted_identifiers is set on the boot registry. Hibernate then marks every
   * identifier quoted, so the boot model's own quoting says nothing about how the schema was annotated.
   */
  private static boolean globallyQuoted(Metadata metadata) {
    Object value = hibernateSetting(metadata, "hibernate.globally_quoted_identifiers");
    return value != null && Boolean.parseBoolean(value.toString().trim());
  }

  /** A setting the boot registry holds; null when it is unset or the model is not a MetadataImplementor. */
  private static Object hibernateSetting(Metadata metadata, String name) {
    if (!(metadata instanceof org.hibernate.boot.spi.MetadataImplementor)) {
      return null;
    }
    return ((org.hibernate.boot.spi.MetadataImplementor) metadata)
        .getMetadataBuildingOptions()
        .getServiceRegistry()
        .requireService(org.hibernate.engine.config.spi.ConfigurationService.class)
        .getSettings()
        .get(name);
  }

  /** hibernate.default_schema as the factory reports it in its properties; empty when none is set. */
  private static String factoryDefaultSchema(EntityManagerFactory emf) {
    Object value = emf.getProperties().get("hibernate.default_schema");
    return value == null ? "" : value.toString().trim();
  }

  /** The schema as annotated on @Table, through the same trim as the table name; empty when none is named. */
  private static String rawTableSchema(EntityType<?> root) {
    Table t = root.getJavaType().getAnnotation(Table.class);
    return storedName(t == null ? "" : t.schema(), "");
  }

  /**
   * The table name as annotated, quoting and all, with NO refusal: the sort key of the multi-entity entry
   * points, because a Comparator must not throw (a refusal escaping List.sort would be thrown uncollected
   * and would name whichever entity the sort compared first); the refusal of a quoted name is tableName()'s
   * and is raised inside the walk's try, where it is collected like every other.
   */
  private static String rawTableName(EntityType<?> root) {
    Table t = root.getJavaType().getAnnotation(Table.class);
    return storedName(t == null ? "" : t.name(), root.getName());
  }

  /**
   * The name Hibernate stores for an annotated column or table name, before any quote check: the text is
   * trimmed of leading and trailing whitespace (Character.isWhitespace), and a name that is empty or blank
   * is absent, so the implicit name (the attribute's or the entity's) is used. This is what
   * Identifier.toIdentifier does with the same text, so an override keyed by the stored name resolves.
   */
  static String storedName(String annotated, String implicit) {
    int[] bounds = trimmedBounds(annotated);
    return bounds[0] == bounds[1] ? implicit : annotated.substring(bounds[0], bounds[1]);
  }

  /**
   * The start (inclusive) and end (exclusive) of the text once leading and trailing whitespace
   * (Character.isWhitespace) is dropped. The one trim every name read goes through: storedName, which
   * columnName and rawTableName call, and isQuoted.
   */
  private static int[] trimmedBounds(String text) {
    int start = 0;
    int end = text.length();
    while (start < end && Character.isWhitespace(text.charAt(start))) {
      start++;
    }
    while (start < end && Character.isWhitespace(text.charAt(end - 1))) {
      end--;
    }
    return new int[] {start, end};
  }

  /**
   * Hibernate strips a quoted name down to its bare text; the annotation text keeps the quotes, so this
   * path refuses it. The rule is Hibernate 6.6's Identifier.toIdentifier and Identifier.isQuoted: the text
   * is trimmed of leading and trailing whitespace (Character.isWhitespace), then isQuoted(name, start, end)
   * holds when {@code start + 2 < end}, that is at least three characters, and the first character is a
   * backtick, a bracket or a double quote whose closing partner (backtick, closing bracket, double quote)
   * is the last. A lone leading delimiter is part of the name and is stored as written, and so is a
   * delimiter pair with nothing between its two characters.
   */
  static boolean isQuoted(String name) {
    int[] bounds = trimmedBounds(name);
    int start = bounds[0];
    int end = bounds[1];
    if (start + 2 >= end) {
      return false;
    }
    char last = name.charAt(end - 1);
    switch (name.charAt(start)) {
      case '`':
        return last == '`';
      case '[':
        return last == ']';
      case '"':
        return last == '"';
      default:
        return false;
    }
  }

  /**
   * An overrides key that names no column of the table is refused, never ignored, before any column is
   * mapped. The keys are listed in canonical (UTF-16 code-unit) order because a Map carries no insertion
   * order. Shared by both paths.
   */
  static void refuseUnknownOverrides(String table, Set<String> columns, Map<String, QsType> overrides) {
    List<String> unknown = new ArrayList<>();
    for (String key : overrides.keySet()) {
      if (!columns.contains(key)) {
        unknown.add(key);
      }
    }
    if (!unknown.isEmpty()) {
      unknown.sort(String::compareTo);
      throw new IllegalArgumentException(
          "overrides name columns that are not in table \"" + table + "\": " + String.join(", ", unknown));
    }
  }

  /**
   * Refusals collected while the column names were gathered, or while the multi-entity entry points walked
   * their entities: the one whose table, then column, sorts first by UTF-16 code unit is thrown, so the
   * message names the same column on every run whatever order the metamodel's Set, the boot model's walk or
   * a factory's entity set produced. Shared by both paths and by the multi-entity entry points.
   */
  static void throwCanonicalFirst(List<UnmappedColumnTypeException> deferred) {
    deferred.stream()
        .min(
            Comparator.comparing(UnmappedColumnTypeException::getTable, String::compareTo)
                .thenComparing(UnmappedColumnTypeException::getColumn, String::compareTo))
        .ifPresent(
            first -> {
              throw first;
            });
  }

  /**
   * The family a DDL type text belongs to under the anchored word-prefix rule. SERIAL is its
   * own family: the word means an unsigned 64-bit type on MySQL and MariaDB and a signed 32-bit one on
   * PostgreSQL, so the CALLER judges it by the dialect hint it has (none, on either Java path, which
   * therefore refuse it).
   */
  enum DdlFamily {
    NONE,
    TIME_OF_DAY,
    UNSIGNED_64,
    SERIAL,
    UUID
  }

  /** The first words of the unsigned family: bigint and the adapter's own 64-bit spellings. */
  static final Set<String> SIXTY_FOUR_BIT_WORDS = Set.of("bigint", "int8", "int64");

  /** The words a DDL type text stops at: a constraint, a default, a generated clause. */
  static final Set<String> DDL_STOP_WORDS =
      Set.of(
          "not", "null", "default", "primary", "auto_increment", "references", "check", "unique",
          "comment", "collate", "character", "constraint", "generated", "as", "stored", "virtual");

  /**
   * The leading type words of a DDL text: every parenthesized group removed wherever it appears (a (n) or
   * (n, m) length or precision suffix, a CHECK (...) clause's parentheses), lowercased, split on whitespace
   * and cut at the first stop word. Null or blank gives an empty list. Shared by both paths.
   */
  static List<String> ddlWords(String ddl) {
    List<String> words = new ArrayList<>();
    if (ddl == null) {
      return words;
    }
    for (String word : ddl.replaceAll("\\([^)]*\\)", " ").toLowerCase(Locale.ROOT).trim().split("\\s+")) {
      if (word.isEmpty() || DDL_STOP_WORDS.contains(word)) {
        break;
      }
      words.add(word);
    }
    return words;
  }

  /**
   * The ONE algorithm for a DDL type text: the FIRST word decides, the words compared whole.
   * "time" or "timetz" is the time-of-day family whatever follows (so "timestamp" is a different word and
   * "TIMESTAMP WITH TIME ZONE" is no family); "bigint", or one of the adapter's own 64-bit spellings,
   * "int8" and "int64", with "unsigned" or "zerofill" anywhere before the first stop word
   * is the unsigned family (zerofill counts as unsigned); a first word "serial" by itself, whatever
   * follows, is the SERIAL family, which the caller judges by its dialect hint (MySQL's and MariaDB's
   * SERIAL is an alias of BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE and refuses; under any other
   * dialect the word is no DDL family and the language type decides; with no hint it is refused, the
   * fail-closed side, which is the Java paths' case: the hint is caller-supplied in every language, and a
   * columnDefinition is dialect-less text, so neither Java entry point takes one); "uuid" is the UUID
   * family; anything else is NONE.
   */
  static DdlFamily ddlFamily(String ddl) {
    List<String> words = ddlWords(ddl);
    if (words.isEmpty()) {
      return DdlFamily.NONE;
    }
    String first = words.get(0);
    if (first.equals("time") || first.equals("timetz")) {
      return DdlFamily.TIME_OF_DAY;
    }
    if (first.equals("uuid")) {
      return DdlFamily.UUID;
    }
    if (first.equals("serial")) {
      return DdlFamily.SERIAL; // judged by the caller's dialect hint; both Java paths take none and refuse
    }
    if (SIXTY_FOUR_BIT_WORDS.contains(first) && (words.contains("unsigned") || words.contains("zerofill"))) {
      return DdlFamily.UNSIGNED_64;
    }
    return DdlFamily.NONE;
  }

  private static AnnotatedElement member(Attribute<?, ?> a) {
    Member m = a.getJavaMember();
    return m instanceof AnnotatedElement ? (AnnotatedElement) m : null;
  }

  private static <A extends java.lang.annotation.Annotation> A annotation(
      Attribute<?, ?> a, Class<A> type) {
    AnnotatedElement e = member(a);
    return e == null ? null : e.getAnnotation(type);
  }

  /** Whether a mapping writes its column: it has no {@code @Column}, or the one it has is insertable or updatable. */
  private static boolean writes(Column c) {
    return c == null || c.insertable() || c.updatable();
  }

  /**
   * The classes whose class-level {@code @AttributeOverride} reach an attribute of the entity, as Hibernate
   * collects them: the entity class, then each {@code @MappedSuperclass} above it, nearest the entity first,
   * so the first match wins as JPA defines. There is no cutoff at the class that declares the attribute, and a
   * superclass that is not mapped is skipped. (A superclass that is an entity never reaches here: the entity
   * would be a subclass and refused first.)
   */
  private static List<Class<?>> overridingClasses(Class<?> entityClass) {
    List<Class<?>> out = new ArrayList<>();
    for (Class<?> c = entityClass; c != null; c = c.getSuperclass()) {
      if (c == entityClass || c.isAnnotationPresent(MappedSuperclass.class)) {
        out.add(c);
      }
    }
    return out;
  }

  /**
   * The {@code @Column} that governs an attribute: the column of a class-level {@code @AttributeOverride}
   * (or of a member of {@code @AttributeOverrides}) on the entity or on a mapped superclass, nearest the
   * entity first, else the member's own {@code @Column}, else null. The override replaces the member's
   * column whole, as it does in Hibernate, so its name, nullable, insertable, updatable and
   * columnDefinition all apply, and it governs an attribute its own class declares too. A name that
   * matches no attribute governs nothing. Every read of the governing column goes through this one lookup
   * (the {@code governing} function tableSchema builds).
   */
  static Column columnOf(Class<?> entityClass, SingularAttribute<?, ?> a) {
    for (Class<?> c : overridingClasses(entityClass)) {
      for (AttributeOverride o : c.getAnnotationsByType(AttributeOverride.class)) {
        if (o.name().equals(a.getName())) {
          return o.column();
        }
      }
    }
    return annotation(a, Column.class);
  }

  /**
   * The class-level overrides of the entity and of its mapped superclasses that this path cannot honor: an
   * override of a nested embeddable attribute ({@code address.city}), one refusal named by the override's
   * own name, because this path maps no embedded attribute. Every other override is honored by columnOf or
   * is not a column of this table: a name that matches no attribute is ignored (Hibernate ignores it too),
   * and an override whose head is a collection is skipped, since a collection is not a column of this table
   * and the entity maps without it. The head is looked up among all the entity's attributes, plural ones
   * included.
   */
  static List<UnmappedColumnTypeException> nestedOverrideRefusals(
      String table, Class<?> entityClass, java.util.Collection<? extends Attribute<?, ?>> attributes) {
    List<UnmappedColumnTypeException> out = new ArrayList<>();
    for (Class<?> c : overridingClasses(entityClass)) {
      for (AttributeOverride o : c.getAnnotationsByType(AttributeOverride.class)) {
        int dot = o.name().indexOf('.');
        if (dot < 0) {
          continue;
        }
        String head = o.name().substring(0, dot);
        for (Attribute<?, ?> a : attributes) {
          if (a.getName().equals(head)
              && a instanceof SingularAttribute<?, ?>
              && a.getPersistentAttributeType() == Attribute.PersistentAttributeType.EMBEDDED) {
            out.add(
                new UnmappedColumnTypeException(
                    table,
                    o.name(),
                    "attribute override of a nested embeddable attribute (this path maps no embedded"
                        + " attribute)"));
            break;
          }
        }
      }
    }
    return out;
  }

  /**
   * The storage name under default naming: @Column(name), else the attribute name. Three shapes whose
   * storage name the annotation does not give are refused here, while names are collected, so no
   * override can reach them: a @Formula (not a column), a @Column(table) in a secondary table (not in
   * this table) and a quoted name.
   */
  private static String columnName(String table, SingularAttribute<?, ?> a, Column c) {
    if (annotation(a, Formula.class) != null) {
      throw new UnmappedColumnTypeException(table, a.getName(), "formula");
    }
    String name = storedName(c == null ? "" : c.name(), a.getName());
    if (c != null && !c.table().isEmpty()) {
      throw new UnmappedColumnTypeException(table, name, "secondary table \"" + c.table() + "\"");
    }
    if (isQuoted(name)) {
      throw new UnmappedColumnTypeException(table, name, "quoted name");
    }
    return name;
  }

  /**
   * A key and a {@code @Basic(optional = false)} attribute are NOT NULL whatever
   * {@code @Column(nullable)} says (its default is true), as in Hibernate's boot model, which the
   * Hibernate path reads. With a {@code @Column} the column's own flag decides the rest, a primitive
   * included (measured on Hibernate 6.6.4: {@code @Column int} is nullable in the boot column, and the
   * metamodel's {@code isOptional()} says false for it, so that flag must not be consulted there). With no
   * {@code @Column} the metamodel's {@code isOptional()} decides, which is false for a primitive.
   */
  private static boolean nullable(
      Function<SingularAttribute<?, ?>, Column> governing, SingularAttribute<?, ?> a) {
    if (a.isId()) {
      return false;
    }
    Basic basic = annotation(a, Basic.class);
    if (basic != null && !basic.optional()) {
      return false;
    }
    Column c = governing.apply(a);
    return c != null ? c.nullable() : a.isOptional();
  }

  /**
   * The nullability of a column's owner. A column that only read-only attributes map, picked by an
   * overrides entry (see columnOwner), is NOT NULL only when every one of them says so; otherwise it is
   * the owner's own, as before. The Hibernate path reads the same in boundNullable.
   */
  private static boolean columnNullable(
      Function<SingularAttribute<?, ?>, Column> governing,
      SingularAttribute<?, ?> owner,
      List<SingularAttribute<?, ?>> claimants) {
    if (settledByOverride(governing, owner, claimants)) {
      for (SingularAttribute<?, ?> a : claimants) {
        if (nullable(governing, a)) {
          return true;
        }
      }
      return false;
    }
    return nullable(governing, owner);
  }

  /**
   * The column's description. When an overrides entry lifted the read-only refusal (see columnOwner) and the
   * claimants' {@code @Comment}s differ, none of them is more the column's description than another, so
   * there is none; equal comments (or a single claimant) keep the owner's. The Hibernate path reads the same
   * in boundDescription.
   */
  private static Optional<String> description(
      SingularAttribute<?, ?> owner,
      List<SingularAttribute<?, ?>> claimants,
      Function<SingularAttribute<?, ?>, Column> governing) {
    String own = comment(owner);
    if (settledByOverride(governing, owner, claimants)) {
      for (SingularAttribute<?, ?> a : claimants) {
        if (!comment(a).equals(own)) {
          return Optional.empty();
        }
      }
    }
    return own.isEmpty() ? Optional.empty() : Optional.of(own);
  }

  /** Several claimants, none a key, and the owner writes nothing: the case an overrides entry settled. */
  private static boolean settledByOverride(
      Function<SingularAttribute<?, ?>, Column> governing,
      SingularAttribute<?, ?> owner,
      List<SingularAttribute<?, ?>> claimants) {
    return claimants.size() > 1 && !owner.isId() && !writes(governing.apply(owner));
  }

  /** The attribute's {@code @Comment}, or the empty string. */
  private static String comment(Attribute<?, ?> a) {
    Comment c = annotation(a, Comment.class);
    return c == null ? "" : c.value();
  }

  /** Runs before the override lookup: an embedded or association attribute is not one column of this table. */
  private static void refuseNonBasic(String table, String column, SingularAttribute<?, ?> a) {
    Attribute.PersistentAttributeType kind = a.getPersistentAttributeType();
    if (kind == Attribute.PersistentAttributeType.EMBEDDED) {
      throw new UnmappedColumnTypeException(table, column, "embedded " + a.getJavaType().getName());
    }
    if (kind != Attribute.PersistentAttributeType.BASIC) {
      throw new UnmappedColumnTypeException(table, column, "association " + kind);
    }
  }

  /**
   * The storage type of a BASIC attribute as far as the metamodel shows it. A converter or an
   * explicit Hibernate type annotation changes what is stored in a way the metamodel does not expose,
   * so such an attribute is refused unless an override names its column (the Hibernate path maps it
   * from the resolved JDBC Java type instead). A converter is seen on the member (@Convert) and on the
   * entity class (@Convert or @Converts with the attribute's name); an auto-applied converter is seen
   * nowhere and is the documented limit of this path.
   */
  private static QsType basicType(
      EntityType<?> entity,
      String table,
      String column,
      SingularAttribute<?, ?> a,
      Function<SingularAttribute<?, ?>, Column> governing) {
    Column col = governing.apply(a);
    DdlFamily family = col == null ? DdlFamily.NONE : ddlFamily(col.columnDefinition());
    if (family == DdlFamily.UUID) {
      return QsType.STRING; // the first DDL family read: the UUID exception
    }
    if (family == DdlFamily.TIME_OF_DAY) {
      // the second: a time-of-day storage type, refused until a measurement shows how it ingests
      throw new UnmappedColumnTypeException(table, column, col.columnDefinition());
    }
    if (family == DdlFamily.UNSIGNED_64) {
      // the third: an unsigned 64-bit storage type, which overflows the signed 64-bit INTEGER
      throw new UnmappedColumnTypeException(table, column, col.columnDefinition());
    }
    if (family == DdlFamily.SERIAL) {
      // the fourth: judged by the dialect hint, and the metamodel path has NO dialect, so the fail-closed
      // side is the refusal; the overrides map is the remedy (INTEGER for a PostgreSQL column)
      throw new UnmappedColumnTypeException(table, column, col.columnDefinition());
    }
    Convert convert = converterFor(entity, a);
    if (convert != null) {
      throw new UnmappedColumnTypeException(table, column, "converted " + convert.converter().getName());
    }
    JdbcTypeCode code = annotation(a, JdbcTypeCode.class);
    // SqlTypes.JSON is the one admitted code: the attribute is typed as JSON by the ORM. Every other code
    // changes what is stored in a way the metamodel does not show and stays refused.
    boolean json = code != null && code.value() == SqlTypes.JSON;
    if (code != null && !json) {
      throw new UnmappedColumnTypeException(table, column, "jdbc type code " + code.value());
    }
    JdbcType jdbcType = annotation(a, JdbcType.class);
    if (jdbcType != null) {
      throw new UnmappedColumnTypeException(table, column, "jdbc type " + jdbcType.value().getName());
    }
    Type type = annotation(a, Type.class);
    if (type != null) {
      throw new UnmappedColumnTypeException(table, column, "type " + type.value().getName());
    }
    JavaType javaTypeAnnotation = annotation(a, JavaType.class);
    if (javaTypeAnnotation != null) {
      throw new UnmappedColumnTypeException(table, column, "java type " + javaTypeAnnotation.value().getName());
    }
    Class<?> javaType = a.getJavaType();
    Temporal temporal = annotation(a, Temporal.class);
    if (temporal != null && temporal.value() == TemporalType.TIME) {
      // A java.util.Date or Calendar stored as a SQL TIME is the time-of-day storage type the adapters
      // refuse (the Hibernate path reads the resolved JDBC type for the same refusal); the overrides map
      // is the remedy. The message names the declared type, read from the field or from the getter's
      // return type, because Hibernate's metamodel reports a TIME Date attribute as java.sql.Time.
      Member declared = a.getJavaMember();
      String typeName =
          declared instanceof Field f
              ? f.getType().getName()
              : declared instanceof Method m ? m.getReturnType().getName() : javaType.getName();
      throw new UnmappedColumnTypeException(table, column, "temporal TIME " + typeName);
    }
    if (json) {
      return QsType.JSON;
    }
    if (javaType.isEnum()) {
      Enumerated e = annotation(a, Enumerated.class);
      return e != null && e.value() == EnumType.STRING ? QsType.STRING : QsType.INTEGER;
    }
    return JavaTypeMap.map(javaType)
        .orElseThrow(() -> new UnmappedColumnTypeException(table, column, javaType.getTypeName()));
  }

  /**
   * The converter the metamodel path can see for an attribute: @Convert on the member, else a class-level
   * @Convert (or one of a @Converts) whose attributeName is the attribute's name; null when neither names
   * one or the one found has disableConversion() set. An auto-applied converter is announced by neither.
   */
  private static Convert converterFor(EntityType<?> entity, Attribute<?, ?> a) {
    Convert onMember = annotation(a, Convert.class);
    if (onMember != null) {
      return onMember.disableConversion() ? null : onMember;
    }
    // Convert is repeatable: one call returns a direct @Convert and the contents of a @Converts container
    for (Convert c : entity.getJavaType().getAnnotationsByType(Convert.class)) {
      if (c.attributeName().equals(a.getName())) {
        return c.disableConversion() ? null : c;
      }
    }
    return null;
  }
}
