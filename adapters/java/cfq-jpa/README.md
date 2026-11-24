# cfq-jpa

Jakarta Persistence metamodel and Hibernate boot metadata to a constructs-for-quicksight `TableSchema`.

## Install

The adapter depends on `software.amazon.constructsforquicksight:cfq-core`, the jsii-generated Java package of `@cfq/core`. Until the
packages are published, build it with `jsii-pacmak` and install it into your local Maven
repository from the repository layout pacmak writes:

    CORE_VERSION="$(node -p "require('./packages/core/package.json').version")"
    mvn -q install:install-file \
      -Dfile="packages/core/dist/java/software/amazon/constructsforquicksight/cfq-core/${CORE_VERSION}/cfq-core-${CORE_VERSION}.jar" \
      -DpomFile="packages/core/dist/java/software/amazon/constructsforquicksight/cfq-core/${CORE_VERSION}/cfq-core-${CORE_VERSION}.pom"
    mvn -f adapters/java/cfq-jpa/pom.xml -Dcfq.core.version="${CORE_VERSION}" test

The pom also lists `packages/core/dist/java` as a file repository, so after a pacmak build the
install step is optional on a developer machine.

## Hibernate is provided by your application

The adapter compiles against Hibernate ORM 6.6 but does not ship it: `hibernate-core` is a
`provided`-scope dependency, kept out of the artifact because Hibernate is LGPL-licensed. Add
`org.hibernate.orm:hibernate-core` to your own dependencies at the version your application already
uses (6.2 or later, the enum-storage reading documented below). `hibernate-core` must be on the
classpath for every entry point: the adapter loads Hibernate annotation and metamodel classes on
every call, though it never boots Hibernate itself.

## Use

    EntityManagerFactory emf = ...;
    TableSchema schema = CfqJpa.tableSchema(emf.getMetamodel().entity(InventoryItem.class));
    String json = CfqJpa.toJson(schema);            // the wire form core accepts

    Metadata md = new MetadataSources(registry).addAnnotatedClasses(...).buildMetadata();
    List<TableSchema> all = CfqJpa.fromHibernateMetadata(md);

    List<TableSchema> fromFactory = CfqJpa.fromEntityManagerFactory(emf);   // a factory you already hold

`fromHibernateMetadata` reads Hibernate's BOOT model, the `Metadata` you built, and nothing else: the
table and column names are the UNQUOTED physical names Hibernate's binder resolved (naming strategy
applied, quoting stripped, `@AttributeOverride` and `@Column(table)` honored), the types are the JDBC
types of the resolved mappings, and the adapter NEVER builds a `SessionFactory` (a build on your
registry would run `hbm2ddl` under `create` or `create-drop` and drop your tables). So `@Embedded`
attributes are flattened to their resolved columns, a `@Formula` is refused (not a column), a
secondary-table column is refused naming its table, and an auto-applied converter is read through what
it writes. The `overridesByTable` key is `<schema>.<table>` (`sales.orders`) when the table names a schema
(`@Table(schema)`, else the `hibernate.default_schema` setting when one is set), else the unquoted physical
table name, which names only a table with no schema. A bare key for a table whose effective schema is named,
the default schema included, is refused as an unknown key, and so is a map that names one table under both
spellings. The catalog is never part of the key. This is the one key space the Python and .NET
adapters use, and both multi-table entry points read the default schema from the same setting (the boot
`Table` does not carry it, so `fromHibernateMetadata` reads it from the registry the `Metadata` was built
on and `fromEntityManagerFactory` from the factory's properties). Known gap: a schema that only an
`orm.xml` mapping names (the class carries no `@Table(schema)`) is read by `fromHibernateMetadata`,
which sees the resolved boot model, and not by `fromEntityManagerFactory`, which reads the annotations
through the metamodel. On the factory path such a table is keyed by its bare name (or by the default
schema when one is set), so the `overridesByTable` key differs between the two entry points; use the
Hibernate path for a model whose schemas come from `orm.xml`. A test pins both keys. The single-entity `tableSchema` takes no
table key. A caller that keyed a table that names a non-default schema by its bare name now gets the
refusal below. A key that names no table
of the model is refused with `overrides name tables that are not in the model: <k>` (the unknown
table keys by name), never ignored, on both multi-entity entry points. Both return their schemas sorted
by table name, then entity name, and when more than one entity is refused they name the first one in
that order (by table, then column), the same one on every run; a type refusal wins over an unknown
override key, which is reported only when every entity's types mapped (the unknown table keys first,
then the first unknown column key in table order). `fromEntityManagerFactory` reads a factory you ALREADY hold
through its JPA metamodel and builds nothing; it is the metamodel path below over every entity, with
that path's limits, and because the factory shows it the whole entity set it judges a hierarchy as
`fromHibernateMetadata` does: a root entity with subclasses is refused (`inheritance hierarchy`) and
the `@Inheritance` subclass beside it is skipped, so the hierarchy is named once, by its root (ask for
the subclass directly to see its own refusal). The metamodel path (`tableSchema`) reads the
annotations under DEFAULT naming only: it refuses embedded attributes (the metamodel shows an embedded
attribute as one attribute, and this path does not read the columns of its embeddable or the renames
applied to them), `@Formula`, `@Column(table)`, quoted names (a
backtick, double-quote or bracket pair, as Hibernate strips them), a column mapped by two writable
attributes, a column mapped only by read-only attributes when there is more than one of them, and
`@Temporal(TIME)` (a time-of-day storage type). A quoted schema is refused on both entry points; with
`hibernate.globally_quoted_identifiers=true`, which makes Hibernate mark every identifier quoted,
`fromHibernateMetadata` cannot tell an annotated quote from the setting and accepts the schema, so only
`fromEntityManagerFactory` refuses a schema annotated with quotes there. Under a non-default naming strategy (Spring Boot's
`CamelCaseToUnderscoresNamingStrategy`, say) it emits an unannotated attribute's name where the
database has `snake_case`; it cannot see an auto-applied converter (`@Converter(autoApply = true)`)
at all and maps such an attribute by its Java type; use the Hibernate path in either case. When
several attributes map one column (a read-only alias of a key, or of a writable attribute), both paths
pick the owner by the same rule, whatever order the attributes come in: the key owns it, else the one
insertable or updatable attribute, so the alias never shows through. Two refusals follow from that rule,
on both paths: a column two writable attributes map (Hibernate cannot boot it, so it is reached only
through a metamodel that did not come from Hibernate), and a column that only read-only attributes map
when there is more than one of them, which is refused naming them because none is more the column's
description than another (a single read-only attribute has no choice to make and maps). An overrides
entry keyed by that exact column lifts the second refusal and settles the type: the name-first of the
read-only attributes stands for the column, and the column is NOT NULL only when every one of them says
so. When the overrides entry settles such a column and the attributes carry different `@Comment`s,
the column has no description, because none of the comments is more the column's than another; equal
comments are kept. The first refusal has no remedy. A class-level `@AttributeOverride` (or
`@AttributeOverrides`) on the entity or on a mapped superclass is honored on the metamodel path as
Hibernate honors it: every class from the entity up through its mapped superclasses is asked, the
nearest to the entity first, and it makes no difference whether the attribute is inherited or declared
by the class that carries the override. The override's `@Column` replaces the member's whole, so its
name, `nullable`, `insertable`, `updatable` and `columnDefinition` apply. A name that matches no
attribute is ignored, as Hibernate ignores it. An override whose name starts with a collection (an
inherited `@ElementCollection`, say) is skipped, since a collection is not a column of this table. An
override of a nested embeddable attribute such as `address.city` is refused by the override's own
name, because this path maps no embedded attribute; the Hibernate path flattens the embeddable and
honors the dotted name. Both paths also refuse a
`@Temporal(TIME)` column, the Hibernate path because the Java type it resolves (`java.sql.Time` for a
`Date`, `java.util.Calendar`) is not in the type table. A name in `@Column(name)`
or `@Table(name)` is read as Hibernate reads it: trimmed, and a blank one is the attribute's or the
entity's own name. On a JPA metamodel that is not Hibernate's, `tableSchema` for a single entity is
refused, because that metamodel lists no subtypes and the entity cannot be shown not to head a
hierarchy; `fromEntityManagerFactory` sees every entity and maps them when no entity in the factory is
refused, and otherwise throws one refusal for the whole call, so a single association anywhere in the
persistence unit leaves it unmapped on such a provider. Both paths
refuse associations and entities in an inheritance hierarchy, emit the STORAGE name of each column,
never the attribute name, and order columns primary key first, then by name in UTF-16 code-unit order
(`String.compareTo`).

## Type map

Types are STORAGE types. The Hibernate path reads the JDBC Java type of each resolved mapping, and for
an enum (which Hibernate 6.2+ stores with no converter) the resolved JDBC type, so an enum is `STRING`
or `INTEGER` by how it is stored, an enum through an `AttributeConverter<E, String>` is `STRING`, a
`Boolean` through Hibernate's `NumericBooleanConverter` is `INTEGER`, and a `Boolean` through its
`YesNoConverter` arrives as `Character` and is refused (override it to `STRING`). The metamodel path
cannot see what a converter writes and refuses any attribute with `@Convert` (on the member or, by
`attributeName`, on the class), `@JdbcTypeCode`, `@JdbcType`, `@Type` or `@JavaType` until an override
names its column. One `@JdbcTypeCode` value is admitted on the metamodel path: `SqlTypes.JSON`, which
types the attribute as JSON and maps it to `JSON`, as the Hibernate path does for a mapping whose resolved
JDBC type is `SqlTypes.JSON` (a `Map`, a `String` or any Java type); every other code stays refused. JSON
spelled only as `columnDefinition` text on a `String` is `STRING`; override it to `JSON` when you want that.

| Java (storage) type                                                                                                                                                    | QuickSight type |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `Integer`, `Long`, `Short`, `Byte` and their primitives                                                                                                                | `INTEGER`       |
| `BigDecimal`, `Double`, `Float` and the primitives                                                                                                                     | `DECIMAL`       |
| `String`; enum with `@Enumerated(STRING)`; `java.util.UUID` (the one documented exception: its canonical text form is unambiguous)                                     | `STRING`        |
| enum with `@Enumerated(ORDINAL)` or no `@Enumerated` (the JPA default)                                                                                                 | `INTEGER`       |
| `Boolean`, `boolean`                                                                                                                                                   | `BOOLEAN`       |
| `Instant`, `LocalDate`, `LocalDateTime`, `OffsetDateTime`, `ZonedDateTime`, `java.util.Date`, `java.sql.Date`, `java.sql.Timestamp`                                    | `DATETIME`      |
| `byte[]`, `BigInteger`, `Character`, `Duration` (an interval), `LocalTime`, `OffsetTime`, `java.sql.Time` (time of day), `ZoneId`, `ZoneOffset`, `Year`, anything else | refused         |

A refusal is `UnmappedColumnTypeException` with the message
`unmapped column type: table "<t>", column "<c>", source type "<s>"`, where `<c>` is the STORAGE
name. Pass an overrides map (`Map<String, QsType>` by that storage name, never the attribute name;
for the Hibernate path, by table name then storage name) to supply the type yourself. An overrides
key that names no column of the table is refused with
`IllegalArgumentException("overrides name columns that are not in table \"<t>\": <k>")` before any
column is mapped, so a key spelled after the attribute never silently fails to apply.
`columnDefinition` is ignored: the Java type decides, with three families read in both paths and
none lifting a refusal into a mapping, each decided by one anchored word-prefix rule: every
parenthesized argument list is stripped, the words up to the first constraint keyword (`NOT`, `NULL`,
`DEFAULT`, `PRIMARY`, `CONSTRAINT`, `GENERATED` and the rest) are read case-insensitively and whole,
and the first word decides, so `timestamp` is not `time`, `uuid_text` is not `uuid`, and a trailing
`NOT NULL` or `PRIMARY KEY` never turns a refusal into a mapping. A first word of `uuid` marks the UUID
exception and maps the column to `STRING`; a first word of `time` or `timetz` (`time(6)`, `time with
time zone`) marks a time-of-day storage type and refuses the column, as `LocalTime`, `OffsetTime` and
`java.sql.Time` are refused by type (QuickSight has no time-of-day type, and until a measurement record
shows how the service ingests a time-only column declared `DATETIME` the adapter will not guess; choose
with an override); a first word of `bigint`, `int8` or `int64` with `unsigned` or `zerofill` anywhere before
the first constraint keyword (`BIGINT UNSIGNED`, `bigint(20) unsigned NOT NULL`, `BIGINT UNSIGNED ZEROFILL`,
`INT8 UNSIGNED`) marks an unsigned 64-bit storage type, which overflows QuickSight's signed 64-bit `INTEGER`,
and refuses the column (override to `DECIMAL` for a column you know fits). A first word of `serial` means two
types, MySQL's and MariaDB's `SERIAL` (`BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE`, which would be
refused) and PostgreSQL's `serial` (a signed 32-bit auto-increment, which would map to `INTEGER`), and the
adapter rules judge it by a dialect hint; a `columnDefinition` is read with no dialect, so this adapter REFUSES
it on both paths, the fail-closed side, and the override is the remedy (`INTEGER` for a PostgreSQL column,
`DECIMAL` for a MySQL one you know fits). The EF Core and GORM adapters take the hint from their callers,
normalize it to a closed allowlist, and read a `serial` under an allowlisted non-MySQL dialect as no family at
all, so the language type decides there too; a hint outside that allowlist is no hint and refuses there as here.
No column name is refused: a name or a `@Comment` may hold any character, and the writer escapes only
`"`, `\` and the control characters (the short forms, else a lowercase-hex escape), writing every
other character raw; an empty `@Comment` is no description, and the writer omits `description` when it is
absent or empty. The metamodel path orders a composite `@IdClass` key's columns by name (`String.compareTo`),
because the JPA metamodel hands the id attributes back as a `Set` (an `@EmbeddedId` is refused there); the
Hibernate path keeps the bound order (`getIdentifier().getColumns()`), so
the two paths produce identical JSON for single-column keys and differ on the `primaryKey` array of a
composite one.
