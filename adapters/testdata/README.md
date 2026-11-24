# Adapter test data

`expected/inventory_item.json` is the one golden every ORM adapter (Python, TypeScript, Java, .NET, Go)
must reproduce from its own fixture model of the `inventory_items` table. It exists so that a dashboard
authored against a `TableSchema` from one language sees the same `InputColumns` as one authored from
another; a divergence here is a divergence in what QuickSight is told.

## The fixture table

| column             | QuickSight type | nullable | source of truth in each ORM                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | --------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | INTEGER         | no       | primary key; `Long` / `long` / `int64` / ent's implicit `id`                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Zone`             | STRING          | no       | `String` / `string`; a mixed-case column name, pinned through `@Column(name)` / `HasColumnName` / the `column:` tag / `StorageKey`                                                                                                                                                                                                                                                                                                                                          |
| `in_stock`         | BOOLEAN         | no       | `boolean` / `bool`                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `quantity_on_hand` | INTEGER         | no       | `int` / `int32`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `received_at`      | DATETIME        | no       | `java.time.Instant` / `DateTime` / `time.Time`                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `sku`              | STRING          | no       | `String` / `string`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `status`           | STRING          | no       | a string-stored enum (JPA `@Enumerated(STRING)`, EF `HasConversion<string>()`, GORM `string`, ent `String`) with a comment that is, in this order, `Lifecycle`, the no-break space U+00A0, `state`, the form feed U+000C, the control character U+001F, the line separator U+2028 and `ACTIVE,RETIRED`; the writer must write the no-break space and the separator raw, the form feed as its short form and the control as the lowercase-hex escape (the escape rule below) |
| `unit_price`       | DECIMAL         | no       | `BigDecimal` / `decimal` / `float64`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `weight_kg`        | DECIMAL         | yes      | `Double` / `double?` / `*float64` / `Float().Optional()`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `📦_count`         | INTEGER         | yes      | `Integer` / `int?` / `*int32` / `Int32().Optional()`; a supplementary-plane column name (begins with U+1F4E6), declared only as a storage name (`@Column(name)` / `HasColumnName` / the `column:` tag / `StorageKey`) on a field with an ASCII identifier (`boxCount`, `BoxCount`, `box_count`)                                                                                                                                                                             |
| `ﬁll_pct`          | DECIMAL         | yes      | `Double` / `double?` / `*float64` / `Float().Optional()`; a non-ASCII Basic Multilingual Plane column name (begins with U+FB01, the fi ligature), declared the same way on `fillPct` / `FillPct` / `fill_pct`                                                                                                                                                                                                                                                               |

## Rules the golden encodes

- Column order is canonical (the contract and its one exception, a composite `@IdClass` key on cfq-jpa's metamodel path, are in `../README.md`): primary key columns first in key order, then the rest sorted by name,
  ordinal, by UTF-16 code unit, ascending (`Zeta` before `alpha`; no locale, no case folding). Each
  adapter names its comparator in code: Python a `sorted` key of `s.encode('utf-16-be', 'surrogatepass')`,
  JavaScript the `<` operator (UTF-16 code units natively), Java `String.compareTo`, .NET
  `StringComparer.Ordinal`, Go a lexicographic comparator over `utf16.Encode([]rune(s))` (never bare
  `strings.Compare`, which is code-point order). `Zone` is in the fixture so that a case-folding or
  locale-aware sort fails it; `📦_count` (code units D83D DCE6) and `ﬁll_pct` (FB01) are in it so that a
  code-point sort fails it (code-point order puts U+1F4E6 after U+FB01). ORM declaration order is not
  used because the JPA metamodel returns attributes as a `Set` and EF Core orders properties itself.
- Column names are STORAGE names: the database column the ORM resolved (`@Column(name)`, `HasColumnName`,
  the GORM `column:` tag, ent `StorageKey`), never the model's field or attribute name. The two
  non-identifier names above exist only as storage names; the fields behind them are ASCII identifiers.
  The `overrides` map every adapter takes is keyed by the storage name too, and a refusal names it; an
  override key that names no column of the table (a field name, a typo) is refused by every adapter
  with `overrides name columns that are not in table "<t>": <k>` before any column is mapped, so a
  misspelled override never silently fails to apply.
- `nullable` is always written, and written as `true` when the ORM or the struct leaves it unset
  (unset means nullable). `description` is written only when the ORM carries a NON-EMPTY column comment:
  an absent comment and an empty one are the same absence, omitted by every one of the eight writers (the
  Java, .NET and Go writers test the string for emptiness; the Python and TypeScript writers do the same).
- The column type key is `qsType` (the jsii member `ColumnSchema.qsType`; `type` is a Go reserved word).
- `primaryKey` is omitted when the table has none.
- `provenance` is adapter-specific (`{"adapter": "cfq-jpa", "source": "<fully qualified model name>"}`)
  and is therefore not in the golden. A test removes `provenance` from the adapter's output before the
  comparison and asserts it separately.
- The adapter golden tests compare parsed JSON trees (the adapter output minus `provenance` against
  this file), so an adapter's correctness never depends on whitespace. The WRITER tests compare
  BYTES: each language serializes a hand-built model of this table and asserts the bytes equal this
  file's, with no reformatting of either side (the file is the compact wire form and has no trailing
  newline; a newline an editor appends is a red test), which is why the file is one line in the wire form and why
  every writer follows ONE escape rule over every string field: escape only `"`, `\` and the control
  characters U+0000 to U+001F (the five short forms `\b`, `\f`, `\n`, `\r`, `\t`; every other control as a
  backslash, `u` and four LOWERCASE hex digits), and write everything else raw (every non-ASCII character,
  `<`, `>`, `&`, the no-break space U+00A0, U+2028 and U+2029). The writer is one named call per
  language: Node `JSON.stringify` (its default); Python `json.dumps(value, ensure_ascii=False,
separators=(",", ":"))`; Java Jackson `ObjectMapper.writeValueAsString` with no pretty printer and a
  custom `CharacterEscapes` for lowercase hex (Jackson's default is uppercase); .NET `System.Text.Json`
  with a hand-written `JavaScriptEncoder` subclass (every built-in encoder escapes the supplementary
  planes); Go `cfqwire.Marshal`, a `json.Encoder` with `SetEscapeHTML(false)`, the trailing newline
  stripped and a post-pass that restores U+2028 and U+2029 to raw bytes (Go's encoder escapes them
  unconditionally), never `json.Marshal`. The two non-ASCII names make an escaping writer red; the
  `status` description's no-break space, form feed, control character and line separator make a wrong
  control spelling (uppercase hex, or six characters where the short form is due), an escaped no-break
  space or an escaped separator red. No column name is refused by any adapter.

## Refusals

Every adapter refuses, with `unmapped column type: table "<t>", column "<c>", source type "<s>"`, the
first column in canonical order whose type has no entry in that adapter's type table. `<c>` is the
storage name, the key an override for that column takes. The source type text is the ORM's own name
for the type (`byte[]`, `System.Byte[]`, `bytes`, `[]byte`), so only the prefix up to `source type "`
is shared across languages. Two refusals hold for every adapter whatever the ORM: an unsigned 64-bit
storage type (it overflows QuickSight's signed 64-bit `INTEGER`; override to `DECIMAL` for a column
that fits) and a time-of-day storage type (QuickSight has no time-only type, and no measurement record
says how a time-only column declared `DATETIME` ingests; choose with an override). Both are also
refused through their DDL spellings where the ORM lets a column declare one (`columnDefinition`,
`HasColumnType`, a GORM `type:` tag): `bigint unsigned` (also `int8 unsigned` and `int64 unsigned`) and the
`time` spellings, matched by one anchored word-prefix rule: every parenthesized argument list stripped, the
words up to the first constraint keyword (`NOT`, `NULL`, `DEFAULT`, `PRIMARY`, `CONSTRAINT`, `GENERATED` and
the rest) read case-insensitively and whole, the first word deciding (`time` or `timetz`; `bigint`, `int8` or
`int64` with `unsigned` or `zerofill` anywhere before the first stop word; `uuid`), so `timestamp` is not
`time`, `uuid_text` is not `uuid`, and a trailing `NOT NULL` or `PRIMARY KEY` never turns a refusal into a
mapping. A first word `serial` is judged by the DIALECT HINT the CALLER passes (an EF Core provider name as
`providerName`, a GORM dialector name as `TableSchemaWithDialect`'s second argument, Prisma's `options.dialect`,
SQLAlchemy's `dialect=` keyword; no adapter reads one from its ORM; the SQLAlchemy keyword is RESERVED:
that adapter reads no DDL text today, so `dialect=` is type-checked and carried and judges nothing), normalized to one CLOSED allowlist in every
language before it decides anything: `mysql` or `mariadb` in any case, a `mysql+<driver>` or `mariadb+<driver>`
spelling, an EF Core provider name containing `MySql` or `MariaDb` (a substring test over a name that holds a dot)
and the GORM dialector `mysql` are the MySQL-or-MariaDB hint, under
which `SERIAL` is `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE` and is refused as unsigned; `postgresql`,
`postgres`, `sqlite`, `mssql`, `oracle`, the Prisma providers `sqlserver` and `cockroachdb`, the `+<driver>`
forms of the first five (never of `sqlserver` or `cockroachdb`), their EF Core provider names and the GORM dialectors `postgres`, `sqlite` and `sqlserver` are the
allowlisted other dialects, under which the word is NO DDL family and decides nothing, so the language type maps
the column (a `long`, an `int64`, an `Int` scalar to `INTEGER` by its own table; a `string` column spelled
`serial` is `STRING` there), never a direct `INTEGER` off the word; and any other value, the empty string
included, is no hint: with no dialect known (a JPA `columnDefinition`, which is read with none; an EF Core or
GORM read given no hint, an empty string or a name outside the allowlist) it is refused, and the override is the
remedy. No column name is refused.
