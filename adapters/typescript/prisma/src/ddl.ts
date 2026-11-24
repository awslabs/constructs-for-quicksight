// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The family a DDL type text belongs to under the one algorithm every adapter that reads DDL text
 * runs: an ANCHORED word-prefix rule. Strip every parenthesized argument list wherever it appears,
 * collapse whitespace, split into words up to the first stop word, compare the words
 * case-insensitively and WHOLE (timestamp is not time, uuid_text is not uuid), and let the FIRST
 * word decide. The match is never on the whole text: a trailing NOT NULL or PRIMARY KEY made a
 * whole-text or whole-sequence match fail open into INTEGER.
 */
export type DdlFamily = 'time-of-day' | 'unsigned-64' | 'uuid' | undefined;

/** The words a type text stops at: a constraint, a default, a generated clause. */
const STOP_WORDS = new Set([
  'not',
  'null',
  'default',
  'primary',
  'auto_increment',
  'references',
  'check',
  'unique',
  'comment',
  'collate',
  'character',
  'constraint',
  'generated',
  'as',
  'stored',
  'virtual',
]);

/**
 * A Prisma native-type attribute NAME normalized into DDL words through a direct CLOSED TABLE. The
 * name is camel-cased (UnsignedBigInt, Timetz, Uuid), not words, so the anchored rule had nothing
 * to anchor on. Four entries, keyed by the lowercased name so the lookup is case-insensitive:
 * UnsignedBigInt -> bigint unsigned (the adapter's own one-word spelling of Prisma's one unsigned
 * 64-bit native type), Time -> time, Timetz -> timetz, Uuid -> uuid; EVERY other name maps to its
 * own lowercase form UNSPLIT (UnsignedInt -> unsignedint, VarChar -> varchar, Money -> money,
 * Timestamp -> timestamp), so no name outside the table can read as a time-of-day, UUID or unsigned
 * 64-bit spelling by accident (a case-split's output for an untested name was whatever the split
 * produced). The lowercase arm is the identity on the lowercased name.
 */
const NATIVE_TYPE_WORDS: ReadonlyMap<string, string> = new Map([
  ['unsignedbigint', 'bigint unsigned'],
  ['time', 'time'],
  ['timetz', 'timetz'],
  ['uuid', 'uuid'],
]);

export function nativeTypeWords(name: string): string {
  const lower = name.toLowerCase();
  return NATIVE_TYPE_WORDS.get(lower) ?? lower;
}

/**
 * The dialect hint NORMALIZED to a CLOSED allowlist: 'mysql' for the MySQL-or-MariaDB hint,
 * 'other' for an allowlisted dialect whose `serial` is no DDL family, and undefined for NO HINT.
 * The hint is the CALLER's: `options.dialect`, a Prisma provider name, here; the table also
 * carries the SQLAlchemy, EF Core and GORM spellings, because ddlFamily takes any string and the
 * adapters in every language share one table.
 */
export type DialectHint = 'mysql' | 'other' | undefined;

/** The two names whose SERIAL is BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE (the GORM dialector `mysql` is the first). */
const MYSQL_NAMES = new Set(['mysql', 'mariadb']);
/** The allowlisted other dialects: the five SQLAlchemy names and the Prisma providers sqlserver and cockroachdb. */
const OTHER_NAMES = new Set([
  'postgresql',
  'postgres',
  'sqlite',
  'mssql',
  'oracle',
  'sqlserver',
  'cockroachdb',
]);
/** The FIVE fall-through names that take a `+<driver>` suffix (a SQLAlchemy URL driver spelling); `sqlserver` and `cockroachdb` are Prisma provider names, never URL schemes, so they take none. */
const OTHER_PLUS_NAMES = new Set(['postgresql', 'postgres', 'sqlite', 'mssql', 'oracle']);
/** The words an EF Core provider's dotted invariant name carries for an allowlisted other dialect, lowercased. */
const OTHER_PROVIDER_WORDS = ['postgresql', 'sqlserver', 'sqlite', 'oracle'];

/**
 * A value that, lowercased, is `mysql` or `mariadb`, starts with `mysql+` or `mariadb+` (a
 * SQLAlchemy URL driver spelling, `mysql+pymysql`, `mariadb+pymysql`), or contains a dot and
 * contains `mysql` or `mariadb` anywhere (`Pomelo.EntityFrameworkCore.MySql`,
 * `MySql.EntityFrameworkCore`), is 'mysql'. A value that, lowercased, is one of the OTHER_NAMES,
 * starts with one of the FIVE OTHER_PLUS_NAMES plus `+` (`postgresql+psycopg2`), or contains a dot
 * and contains one of the OTHER_PROVIDER_WORDS anywhere (`Npgsql.EntityFrameworkCore.PostgreSQL`,
 * `Microsoft.EntityFrameworkCore.SqlServer`, `Microsoft.EntityFrameworkCore.Sqlite`,
 * `Oracle.EntityFrameworkCore`), is 'other'. The dotted-name match is a SUBSTRING test over the
 * lowercased value, and only a value with a dot gets it (the dot is what tells an EF Core provider
 * name from a bare word, so `mysqlx` and `postgresqlx` get no substring match). ANY other value,
 * the empty string, whitespace, a typo (`mysq`) and the Prisma provider `mongodb` included, is
 * undefined, no hint: the value is never trimmed and never matched as a bare substring, so an
 * unrecognized spelling can never read as a non-MySQL dialect and map a `serial` column.
 */
export function dialectHint(dialect: string | undefined): DialectHint {
  if (dialect === undefined) return undefined;
  const lower = dialect.toLowerCase();
  if (MYSQL_NAMES.has(lower) || lower.startsWith('mysql+') || lower.startsWith('mariadb+')) {
    return 'mysql';
  }
  if (OTHER_NAMES.has(lower)) return 'other';
  const plus = lower.indexOf('+');
  if (plus > 0 && OTHER_PLUS_NAMES.has(lower.slice(0, plus))) return 'other'; // postgresql+psycopg2, sqlite+pysqlite
  if (lower.includes('.')) {
    // an EF Core provider's dotted invariant name: a substring test, as stated above
    if (lower.includes('mysql') || lower.includes('mariadb')) return 'mysql';
    if (OTHER_PROVIDER_WORDS.some((word) => lower.includes(word))) return 'other';
  }
  return undefined;
}

/** The leading type words of a DDL text: argument lists stripped, lowercased, cut at the first stop word. */
export function ddlWords(text: string): string[] {
  const words: string[] = [];
  for (const word of text
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .split(/\s+/)) {
    if (word === '') continue;
    if (STOP_WORDS.has(word)) break;
    words.push(word);
  }
  return words;
}

/**
 * `dialect` is the DIALECT HINT, the one input that decides a first word `serial`, read through
 * dialectHint's closed allowlist first: under the MySQL-or-MariaDB hint the word is BIGINT UNSIGNED
 * and the unsigned family; under an allowlisted other dialect it is NO DDL FAMILY: the word decides
 * nothing, `undefined` is returned, and the caller's scalar or language-type table maps the column
 * (an Int to INTEGER there; this function never answers INTEGER off a word); with no hint, an
 * absent value, the empty string or any value outside the allowlist, it is the unsigned family,
 * refused, the fail-closed side. The hint is CALLER-SUPPLIED: this adapter passes
 * `options.dialect`, the Prisma provider name, because the DMMF carries no datasource block for it
 * to read; the adapters in the other languages pass the caller's EF Core provider name or GORM
 * dialect string to the same shape of function, normalized through the same table.
 */
export function ddlFamily(text: string, dialect?: string): DdlFamily {
  const words = ddlWords(text);
  const first = words[0];
  if (first === undefined) return undefined;
  if (first === 'time' || first === 'timetz') return 'time-of-day'; // whatever follows: time(6) with time zone
  if (first === 'uuid') return 'uuid';
  if (first === 'serial') return dialectHint(dialect) === 'other' ? undefined : 'unsigned-64';
  if (first === 'bigint' && (words.includes('unsigned') || words.includes('zerofill'))) {
    return 'unsigned-64'; // unsigned or zerofill anywhere before the first stop word; zerofill counts as unsigned
  }
  return undefined;
}
