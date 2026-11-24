// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Package cfqgorm reads a GORM model's parsed schema and emits a constructs-for-quicksight
// TableSchema. It uses schema.Parse only: no *gorm.DB, no connection; the one dialect fact it needs, for a
// type:serial tag, is the dialector NAME the caller passes to TableSchemaWithDialect, normalized to a
// closed allowlist.
package cfqgorm

import (
	"fmt"
	"reflect"
	"regexp"
	"strings"
	"sync"

	"github.com/aws/jsii-runtime-go"
	"github.com/awslabs/constructs-for-quicksight-go/cfqcore"
	"github.com/awslabs/constructs-for-quicksight/adapters/go/cfqwire"
	"gorm.io/gorm/schema"
)

// Adapter is the provenance adapter name this package writes.
const Adapter = "cfq-gorm"

// TableSchema parses model (a struct or pointer to struct) with GORM's default naming strategy and
// maps every column through the type table over the Go-kind-derived GORMDataType. The first column,
// in canonical order, whose type is outside the table is refused with *cfqwire.UnmappedColumnTypeError.
func TableSchema(model any) (*cfqcore.TableSchema, error) {
	return TableSchemaWithOverrides(model, nil)
}

// TableSchemaWithOverrides is TableSchema with a QuickSight type per STORAGE column name; an entry
// wins over the mapping and over a type refusal of that column. A key that names no column of the
// table is refused with a plain error before any column is mapped. No dialect is known on this path,
// so a type:serial tag is refused (see TableSchemaWithDialect).
func TableSchemaWithOverrides(model any, overrides map[string]cfqcore.QsType) (*cfqcore.TableSchema, error) {
	return TableSchemaWithDialect(model, "", overrides)
}

// TableSchemaWithDialect is TableSchemaWithOverrides with a CALLER-SUPPLIED DIALECT HINT: the name a GORM
// dialector reports, db.Dialector.Name() ("mysql", "postgres", "sqlite", "sqlserver"), passed by the caller
// because schema.Parse runs here with no *gorm.DB, and normalized to a closed allowlist before it decides
// anything (serialMapsUnder). It decides one word, a type: tag whose first word is serial: under "mysql" (or
// "mariadb", which rides the same driver) the word is MySQL's SERIAL, BIGINT UNSIGNED NOT NULL AUTO_INCREMENT
// UNIQUE, and the column is refused; under an allowlisted other name, "postgres", "sqlite", "sqlserver" among
// them, the word is no DDL family and the Go kind decides (an int64 maps to INTEGER by the kind table, never
// by the word); the empty string, and any name outside the allowlist, is no dialect known and refuses, the
// fail-closed side. Nothing else reads the dialect.
func TableSchemaWithDialect(model any, dialect string, overrides map[string]cfqcore.QsType) (*cfqcore.TableSchema, error) {
	s, err := schema.Parse(model, &sync.Map{}, schema.NamingStrategy{})
	if err != nil {
		return nil, fmt.Errorf("cfqgorm: parse %T: %w", model, err)
	}
	primaryKey := make([]string, 0, len(s.PrimaryFields))
	for _, f := range s.PrimaryFields {
		primaryKey = append(primaryKey, f.DBName)
	}
	// No column name is refused: cfqwire.Marshal writes every name raw but the JSON control set.
	// An override key that names no column is refused, never ignored, before any column is mapped. A Go
	// map has no order, so the unknown keys are listed in canonical (UTF-16 code-unit) order.
	var unknown []string
	for key := range overrides {
		if _, known := s.FieldsByDBName[key]; !known {
			unknown = append(unknown, key)
		}
	}
	if len(unknown) > 0 {
		return nil, fmt.Errorf("overrides name columns that are not in table \"%s\": %s", s.Table, strings.Join(cfqwire.Order(unknown, nil), ", "))
	}
	columns := make([]*cfqcore.ColumnSchema, 0, len(s.DBNames))
	for _, dbName := range cfqwire.Order(s.DBNames, primaryKey) {
		f := s.FieldsByDBName[dbName]
		typ, ok := overrides[dbName]
		if !ok {
			typ, ok = mapField(f, dialect)
		}
		if !ok {
			return nil, &cfqwire.UnmappedColumnTypeError{Table: s.Table, Column: dbName, SourceType: sourceType(f, dialect)}
		}
		c := &cfqcore.ColumnSchema{
			Name:     jsii.String(dbName), // the storage name GORM resolved (the column: tag or its naming strategy)
			QsType:   typ,
			Nullable: jsii.Bool(!f.NotNull && !f.PrimaryKey),
		}
		if f.Comment != "" {
			c.Description = jsii.String(f.Comment)
		}
		columns = append(columns, c)
	}
	pk := make([]*string, 0, len(primaryKey))
	for _, k := range primaryKey {
		pk = append(pk, jsii.String(k))
	}
	return &cfqcore.TableSchema{
		Name:       jsii.String(s.Table),
		Columns:    &columns,
		PrimaryKey: &pk,
		Provenance: &cfqcore.TableSchemaProvenance{Adapter: jsii.String(Adapter), Source: jsii.String(s.ModelType.String())},
	}, nil
}

// ToJSON writes the TableSchema wire JSON.
func ToJSON(s *cfqcore.TableSchema) ([]byte, error) {
	return cfqwire.Marshal(s)
}

// mapField is the whole type table, read over Field.GORMDataType: the type GORM derived from the Go
// kind in ParseField and copied before a `type:` tag replaces DataType, so the tag's DDL text
// (json, varchar(255), decimal(10,2)) never reaches this table; every adapter ignores DDL type text and
// types by the language type. Four tag families ARE read, through ddlFamilyOf (the anchored word-prefix
// rule), and none lifts a refusal into a mapping: a first word `uuid`, the documented exception, maps to
// STRING (GORM has no UUID DataType and derives bytes from a [16]byte); a first word `time` or `timetz`
// marks a time-of-day storage type and refuses the column until a measurement shows how QuickSight ingests
// one; a first word `bigint`, `int8` or `int64` with `unsigned` or `zerofill` before the first stop word
// marks an unsigned 64-bit storage type and refuses the column; a first word `serial` by itself is judged by
// the caller's dialect hint, normalized to the closed allowlist: refused under mysql or mariadb (MySQL's
// BIGINT UNSIGNED alias), with no dialect, and under a name outside the allowlist; under an allowlisted
// other dialect (PostgreSQL's signed 32-bit serial among them) the word is NO family and this function falls
// through to the GORMDataType switch, so the Go kind decides (an int64 is INTEGER by the kind table, never by
// the word). An unsigned 64-bit field is refused by its Go KIND (uint64, uint, uintptr), never by
// Field.Size, which a size: tag changes: it overflows QuickSight's signed 64-bit INTEGER.
func mapField(f *schema.Field, dialect string) (cfqcore.QsType, bool) {
	switch ddlFamilyOf(f.TagSettings["TYPE"]) {
	case ddlUUID:
		return cfqcore.QsType_STRING, true
	case ddlTimeOfDay, ddlUnsigned64:
		return "", false
	case ddlSerial:
		if maps := serialMapsUnder(dialect); maps == nil || !*maps {
			return "", false // MySQL's SERIAL, or no dialect known (empty, or outside the allowlist): the fail-closed side
		}
		// an allowlisted non-MySQL dialect: no family, the Go kind decides below
	}
	switch f.GORMDataType {
	case schema.Bool:
		return cfqcore.QsType_BOOLEAN, true
	case schema.Int:
		return cfqcore.QsType_INTEGER, true
	case schema.Uint:
		if isUnsigned64Kind(f) {
			return "", false
		}
		return cfqcore.QsType_INTEGER, true
	case schema.Float:
		return cfqcore.QsType_DECIMAL, true
	case schema.String:
		return cfqcore.QsType_STRING, true
	case schema.Time:
		return cfqcore.QsType_DATETIME, true
	case "json":
		// A Go type whose GormDataType() hook answers json is a column the ORM itself types as JSON. The
		// arm reads GORMDataType, never DataType, so a type:json tag on a string stays STRING.
		return cfqcore.QsType_JSON, true
	}
	return "", false
}

// isUnsigned64Kind reports whether the field's Go kind, pointers removed, is a 64-bit unsigned integer: uint64,
// or uint and uintptr, which are 64 bits wide on every platform in scope. GORM's Field.Size is not consulted
// (a size:32 tag sets it to 32 on a uint64, and a uintptr gets 0). GORM v1.25.12 refuses a struct holding a
// uintptr before a field reaches this function; the kind stays in the list in case a release lets it through.
func isUnsigned64Kind(f *schema.Field) bool {
	switch f.IndirectFieldType.Kind() {
	case reflect.Uint64, reflect.Uint, reflect.Uintptr:
		return true
	}
	return false
}

// ddlFamily is the family a type: tag's text belongs to under the anchored word-prefix rule; each family is
// a refusal or the UUID exception, never a mapping, except ddlSerial, which the dialect hint judges.
type ddlFamily int

const (
	ddlNone ddlFamily = iota
	ddlTimeOfDay
	ddlUnsigned64
	ddlSerial
	ddlUUID
)

// sixtyFourBitWords are the first words of the unsigned family: bigint and the adapter's own 64-bit spellings.
var sixtyFourBitWords = map[string]bool{"bigint": true, "int8": true, "int64": true}

// The two names whose SERIAL is BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE.
var mysqlNames = map[string]bool{"mysql": true, "mariadb": true}

// The allowlisted other dialects: the five SQLAlchemy names and the Prisma providers sqlserver and cockroachdb; the
// GORM dialectors postgres, sqlite and sqlserver are among them.
var otherNames = map[string]bool{
	"postgresql": true, "postgres": true, "sqlite": true, "mssql": true, "oracle": true, "sqlserver": true, "cockroachdb": true,
}

// The FIVE fall-through names that take a +<driver> suffix (a SQLAlchemy URL driver spelling); sqlserver and cockroachdb
// are provider names, never URL schemes, so they take none.
var otherPlusNames = map[string]bool{"postgresql": true, "postgres": true, "sqlite": true, "mssql": true, "oracle": true}

// The words an EF Core provider's dotted invariant name carries for an allowlisted other dialect, lowercased.
var otherProviderWords = []string{"postgresql", "sqlserver", "sqlite", "oracle"}

// serialMapsUnder is the serial verdict under a dialect hint, the hint NORMALIZED to a CLOSED allowlist (the same
// table in every language): nil for NO HINT, the empty string, whitespace, or any name outside the allowlist (a
// typo, a dialect the table does not name); false for the MySQL-or-MariaDB hint, a name that, lowercased, is mysql
// or mariadb, starts with mysql+ or mariadb+ (a SQLAlchemy driver spelling) or is a dotted provider name containing
// mysql or mariadb, where SERIAL is BIGINT UNSIGNED and refuses; true for an allowlisted other dialect, a name
// that, lowercased, is postgresql, postgres, sqlite, mssql, oracle, sqlserver or cockroachdb, starts with one of
// the FIVE otherPlusNames plus + (sqlserver+x and cockroachdb+x are no hint), or is a dotted provider name
// containing postgresql, sqlserver, sqlite or oracle, where the word is no family and the Go kind decides. The
// dotted-provider match is a SUBSTRING test over the lowercased name, and only a name with a dot gets it. The name
// is never trimmed and never matched as a bare substring outside a dotted name, so the allowlist is closed.
func serialMapsUnder(dialect string) *bool {
	if dialect == "" {
		return nil
	}
	d := strings.ToLower(dialect)
	if mysqlNames[d] || strings.HasPrefix(d, "mysql+") || strings.HasPrefix(d, "mariadb+") {
		return boolP(false)
	}
	if otherNames[d] {
		return boolP(true)
	}
	if plus := strings.IndexByte(d, '+'); plus > 0 && otherPlusNames[d[:plus]] {
		return boolP(true) // postgresql+psycopg2: the +<driver> form of one of the five SQLAlchemy names
	}
	if strings.Contains(d, ".") {
		// an EF Core provider's dotted invariant name: a substring test, as the comment above states
		if strings.Contains(d, "mysql") || strings.Contains(d, "mariadb") {
			return boolP(false)
		}
		for _, w := range otherProviderWords {
			if strings.Contains(d, w) {
				return boolP(true)
			}
		}
	}
	return nil // outside the allowlist: no hint
}

func boolP(b bool) *bool { return &b }

// The words a type text stops at (a constraint, a default, a generated clause).
var ddlStopWords = map[string]bool{
	"not": true, "null": true, "default": true, "primary": true, "auto_increment": true, "references": true,
	"check": true, "unique": true, "comment": true, "collate": true, "character": true, "constraint": true,
	"generated": true, "as": true, "stored": true, "virtual": true,
}

var parenthesized = regexp.MustCompile(`\([^)]*\)`)

// ddlWords is the normalizer the family rule reads: every parenthesized group removed wherever it appears (a
// (n) or (n, m) length or precision suffix, a CHECK (...) clause's parentheses), lowercased, split on whitespace
// and cut at the first stop word. An empty tag gives nil.
func ddlWords(tag string) []string {
	var words []string
	for _, w := range strings.Fields(strings.ToLower(parenthesized.ReplaceAllString(tag, " "))) {
		if ddlStopWords[w] {
			break
		}
		words = append(words, w)
	}
	return words
}

// ddlFamilyOf is the one algorithm for a DDL type text: the FIRST word decides, the words compared whole. A
// whole-text or whole-sequence match would let a trailing constraint make a refusal fail open. "time" or
// "timetz" is the time-of-day family whatever follows (so "timestamp" is a different word and "TIMESTAMP WITH
// TIME ZONE" is no family); "bigint", or one of the adapter's own 64-bit spellings, "int8" and "int64", with
// "unsigned" or "zerofill" anywhere before the first stop word is the unsigned family (zerofill counts as
// unsigned); a first word "serial" by itself, whatever follows, is ddlSerial, which mapField judges by the
// caller's dialect hint; "uuid" is the UUID family; anything else is ddlNone.
func ddlFamilyOf(tag string) ddlFamily {
	words := ddlWords(tag)
	if len(words) == 0 {
		return ddlNone
	}
	switch words[0] {
	case "time", "timetz":
		return ddlTimeOfDay
	case "uuid":
		return ddlUUID
	case "serial":
		return ddlSerial // judged by the caller's dialect hint in mapField
	}
	if sixtyFourBitWords[words[0]] {
		for _, w := range words[1:] {
			if w == "unsigned" || w == "zerofill" {
				return ddlUnsigned64
			}
		}
	}
	return ddlNone
}

// sourceType names what was refused: the type: tag text as written for a time-of-day or unsigned family
// (time(6), BIGINT(20) UNSIGNED) and for a serial word that mapField refuses (MySQL's SERIAL, or no dialect
// known); otherwise the Go kind for an unsigned field (uint64, uint, uintptr; pointers removed, so *uint64
// reads uint64), else GORM's kind-derived data type (bytes). Under an allowlisted other dialect the serial
// word decides nothing, so a refusal there names the kind or the data type.
func sourceType(f *schema.Field, dialect string) string {
	family := ddlFamilyOf(f.TagSettings["TYPE"])
	if family == ddlTimeOfDay || family == ddlUnsigned64 {
		return f.TagSettings["TYPE"]
	}
	// The word serial caused the refusal only where mapField refuses it: MySQL's SERIAL, or no dialect
	// known. Under an allowlisted other dialect the word is no family and the Go kind caused it.
	if maps := serialMapsUnder(dialect); family == ddlSerial && (maps == nil || !*maps) {
		return f.TagSettings["TYPE"]
	}
	if f.GORMDataType == schema.Uint {
		return f.IndirectFieldType.Kind().String()
	}
	return string(f.GORMDataType)
}
