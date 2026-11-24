// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package cfqgorm

import (
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/awslabs/constructs-for-quicksight-go/cfqcore"
	"github.com/awslabs/constructs-for-quicksight/adapters/go/cfq-gorm/fixtures"
	"github.com/awslabs/constructs-for-quicksight/adapters/go/cfqwire"
)

func names(s *cfqcore.TableSchema) []string {
	var out []string
	for _, c := range *s.Columns {
		out = append(out, *c.Name)
	}
	return out
}

func byName(s *cfqcore.TableSchema) map[string]*cfqcore.ColumnSchema {
	out := map[string]*cfqcore.ColumnSchema{}
	for _, c := range *s.Columns {
		out[*c.Name] = c
	}
	return out
}

func TestInventoryItemMatchesTheSharedGolden(t *testing.T) {
	s, err := TableSchema(&fixtures.InventoryItem{})
	if err != nil {
		t.Fatal(err)
	}
	got, err := ToJSON(s)
	if err != nil {
		t.Fatal(err)
	}
	golden, err := os.ReadFile("../../testdata/expected/inventory_item.json")
	if err != nil {
		t.Fatal(err)
	}
	var a map[string]any
	var b any
	if err := json.Unmarshal(got, &a); err != nil {
		t.Fatal(err)
	}
	delete(a, "provenance")
	if err := json.Unmarshal(golden, &b); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(any(a), b) {
		t.Fatalf("wire JSON differs from golden:\n%s\n%s", got, golden)
	}
}

func TestProvenanceNamesAdapterAndModelType(t *testing.T) {
	s, err := TableSchema(&fixtures.InventoryItem{})
	if err != nil {
		t.Fatal(err)
	}
	if *s.Provenance.Adapter != "cfq-gorm" || *s.Provenance.Source != "fixtures.InventoryItem" {
		t.Fatalf("provenance = %q / %q", *s.Provenance.Adapter, *s.Provenance.Source)
	}
}

func TestColumnsAreInCanonicalOrder(t *testing.T) {
	// Zone (capital Z) sorts right after the primary key; 📦_count (UTF-16 D83D DCE6) sorts second to
	// last and ﬁll_pct (FB01) last under cfqwire.Order. A case-folding or locale-aware sort moves
	// Zone; a code-point sort (bare strings.Compare) swaps the last two.
	s, err := TableSchema(&fixtures.InventoryItem{})
	if err != nil {
		t.Fatal(err)
	}
	want := "id,Zone,in_stock,quantity_on_hand,received_at,sku,status,unit_price,weight_kg,📦_count,ﬁll_pct"
	if got := strings.Join(names(s), ","); got != want {
		t.Fatalf("order = %s, want %s", got, want)
	}
}

func TestColumnNamesAreStorageNamesNotFieldNames(t *testing.T) {
	// The field is FillPct; the column GORM resolved from the tag is ﬁll_pct. Adapters emit the
	// storage name.
	s, err := TableSchema(&fixtures.InventoryItem{})
	if err != nil {
		t.Fatal(err)
	}
	cols := byName(s)
	if cols["ﬁll_pct"] == nil || cols["📦_count"] == nil {
		t.Fatalf("storage names missing: %v", names(s))
	}
	if cols["fill_pct"] != nil || cols["box_count"] != nil || cols["FillPct"] != nil {
		t.Fatalf("a field or default name leaked: %v", names(s))
	}
}

func TestBytesIsRefusedFirstInCanonicalOrder(t *testing.T) {
	_, err := TableSchema(&fixtures.Attachment{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) {
		t.Fatalf("want UnmappedColumnTypeError, got %v", err)
	}
	want := `unmapped column type: table "attachments", column "content", source type "bytes"`
	if err.Error() != want {
		t.Fatalf("Error() = %q, want %q", err.Error(), want)
	}
}

func TestTypeTagTextIsIgnored(t *testing.T) {
	// DDL type text is ignored in every adapter and the language type decides. GORM keeps the
	// kind-derived type in Field.GORMDataType while the type: tag replaces DataType, so type:json on
	// a string is STRING, type:varchar(255) on a string is STRING and type:decimal(10,2) on a float64 is
	// DECIMAL, the same answers Java gives for columnDefinition and EF for HasColumnType.
	s, err := TableSchemaWithOverrides(&fixtures.Attachment{}, map[string]cfqcore.QsType{"content": cfqcore.QsType_STRING})
	if err != nil {
		t.Fatal(err)
	}
	cols := byName(s)
	if cols["meta"].QsType != cfqcore.QsType_STRING || cols["label"].QsType != cfqcore.QsType_STRING || cols["price"].QsType != cfqcore.QsType_DECIMAL {
		t.Fatalf("meta=%v label=%v price=%v, want STRING STRING DECIMAL", cols["meta"].QsType, cols["label"].QsType, cols["price"].QsType)
	}
}

func TestOverridesAreKeyedByTheStorageName(t *testing.T) {
	// The field is RawContent, the column is content. An override keyed by the field name or by the
	// naming strategy's raw_content names no column and is REFUSED before any column is mapped (the keys
	// in canonical UTF-16 order: R before r); one keyed by the storage name clears the type refusal.
	_, err := TableSchemaWithOverrides(&fixtures.Attachment{}, map[string]cfqcore.QsType{
		"RawContent":  cfqcore.QsType_STRING,
		"raw_content": cfqcore.QsType_STRING,
	})
	want := `overrides name columns that are not in table "attachments": RawContent, raw_content`
	var u *cfqwire.UnmappedColumnTypeError
	if err == nil || err.Error() != want || errors.As(err, &u) {
		t.Fatalf("err = %v, want the plain error %q", err, want)
	}
	s, err := TableSchemaWithOverrides(&fixtures.Attachment{}, map[string]cfqcore.QsType{"content": cfqcore.QsType_STRING})
	if err != nil {
		t.Fatal(err)
	}
	if byName(s)["content"].QsType != cfqcore.QsType_STRING {
		t.Fatalf("content qsType = %v", byName(s)["content"].QsType)
	}
}

func TestUnknownOverrideKeyIsRefused(t *testing.T) {
	// A known key (sku) is not listed; the unknown one is, with the pinned text.
	_, err := TableSchemaWithOverrides(&fixtures.InventoryItem{}, map[string]cfqcore.QsType{
		"sku": cfqcore.QsType_STRING,
		"zzz": cfqcore.QsType_STRING,
	})
	want := `overrides name columns that are not in table "inventory_items": zzz`
	if err == nil || err.Error() != want {
		t.Fatalf("err = %v, want %q", err, want)
	}
}

func TestUnsigned64IsRefused(t *testing.T) {
	// An unsigned 64-bit integer overflows the signed 64-bit INTEGER and is refused in every adapter; the
	// source type names the Go kind. The refusal keys on the kind, not on Field.Size: a test per kind,
	// uint, uint64 and uintptr, and one with a size: tag. Canonical order on Meter is id, plain, reading,
	// sized, small, so plain (uint) is named first, then reading (uint64), then sized (a uint64 whose
	// size:32 tag does not lift the refusal), then, with those three overridden, small (uint32) maps.
	_, err := TableSchema(&fixtures.Meter{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Column != "plain" || u.SourceType != "uint" {
		t.Fatalf("want a refusal of plain as uint, got %v", err)
	}
	_, err = TableSchemaWithOverrides(&fixtures.Meter{}, map[string]cfqcore.QsType{"plain": cfqcore.QsType_STRING})
	if !errors.As(err, &u) || u.Column != "reading" || u.SourceType != "uint64" {
		t.Fatalf("want a refusal of reading as uint64, got %v", err)
	}
	_, err = TableSchemaWithOverrides(&fixtures.Meter{}, map[string]cfqcore.QsType{"plain": cfqcore.QsType_STRING, "reading": cfqcore.QsType_STRING})
	if !errors.As(err, &u) || u.Column != "sized" || u.SourceType != "uint64" {
		t.Fatalf("want a refusal of sized as uint64 despite its size:32 tag, got %v", err)
	}
	s, err := TableSchemaWithOverrides(&fixtures.Meter{}, map[string]cfqcore.QsType{
		"plain": cfqcore.QsType_STRING, "reading": cfqcore.QsType_STRING, "sized": cfqcore.QsType_STRING,
	})
	if err != nil {
		t.Fatal(err)
	}
	if byName(s)["small"].QsType != cfqcore.QsType_INTEGER {
		t.Fatalf("small qsType = %v, want INTEGER", byName(s)["small"].QsType)
	}
	t.Run("uintptr", func(t *testing.T) {
		// Measured against GORM v1.25.12: schema.Parse refuses a struct that holds a uintptr field, with
		// "unsupported data type" and a pointer address, before any field reaches the adapter. The
		// refusal therefore surfaces as the wrapped parse error. reflect.Uintptr stays in isUnsigned64Kind,
		// the shared list of refused kinds, in case a GORM release lets the kind through.
		_, err := TableSchema(&fixtures.Pointer{})
		if err == nil || !strings.HasPrefix(err.Error(), "cfqgorm: parse *fixtures.Pointer: unsupported data type") {
			t.Fatalf("want the wrapped parse error for the uintptr field, got %v", err)
		}
	})
}

func TestTypeTimeTagIsRefusedAsTimeOfDay(t *testing.T) {
	// A type:time(6) tag marks a time-of-day storage type, read only to refuse: QuickSight has no
	// time-of-day type and nothing measured says how a time-only column declared DATETIME ingests. The
	// matcher strips the (6) argument list and reads the first word; the source type is the tag text as
	// written; an override (DATETIME when the values carry a date) is the remedy.
	_, err := TableSchema(&fixtures.Clock{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Table != "clocks" || u.Column != "opens_at" || u.SourceType != "time(6)" {
		t.Fatalf("want a refusal of opens_at as time(6), got %v", err)
	}
	s, err := TableSchemaWithOverrides(&fixtures.Clock{}, map[string]cfqcore.QsType{"opens_at": cfqcore.QsType_DATETIME})
	if err != nil {
		t.Fatal(err)
	}
	if byName(s)["opens_at"].QsType != cfqcore.QsType_DATETIME {
		t.Fatalf("opens_at qsType = %v, want the override DATETIME", byName(s)["opens_at"].QsType)
	}
}

func TestTypeBigintUnsignedTagIsRefused(t *testing.T) {
	// A type:bigint unsigned tag on a signed int64 marks an unsigned 64-bit storage type and is refused
	// with the tag text as the source type, in either case spelling and with a (20) argument list; the
	// override (DECIMAL for a column the user knows fits) is the remedy and total, a plain int64, is INTEGER.
	// Canonical order: id, reading, rollover, total.
	_, err := TableSchema(&fixtures.Odometer{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Table != "odometers" || u.Column != "reading" || u.SourceType != "bigint unsigned" {
		t.Fatalf("want a refusal of reading as bigint unsigned, got %v", err)
	}
	_, err = TableSchemaWithOverrides(&fixtures.Odometer{}, map[string]cfqcore.QsType{"reading": cfqcore.QsType_DECIMAL})
	if !errors.As(err, &u) || u.Column != "rollover" || u.SourceType != "BIGINT(20) UNSIGNED" {
		t.Fatalf("want a refusal of rollover as BIGINT(20) UNSIGNED, got %v", err)
	}
	s, err := TableSchemaWithOverrides(&fixtures.Odometer{}, map[string]cfqcore.QsType{"reading": cfqcore.QsType_DECIMAL, "rollover": cfqcore.QsType_DECIMAL})
	if err != nil {
		t.Fatal(err)
	}
	if byName(s)["total"].QsType != cfqcore.QsType_INTEGER || byName(s)["reading"].QsType != cfqcore.QsType_DECIMAL {
		t.Fatalf("total=%v reading=%v, want INTEGER DECIMAL", byName(s)["total"].QsType, byName(s)["reading"].QsType)
	}
}

func TestTypeSerialTagIsJudgedByTheDialectHint(t *testing.T) {
	// A type:serial tag is judged by the CALLER-SUPPLIED dialect hint, the dialector name passed to
	// TableSchemaWithDialect (db.Dialector.Name(); schema.Parse runs with no *gorm.DB here), normalized to
	// the closed allowlist first. One subtest per verdict and one for an unknown name: no dialect
	// (TableSchema and TableSchemaWithOverrides pass "") is no dialect known and REFUSES, the fail-closed
	// side; mysql (MariaDB rides the same driver) is BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE and
	// REFUSES; under postgres (allowlisted) the word is NO family and the Go kind decides: Ticket (int64)
	// is INTEGER by the kind table and Token (string, the same tag) is STRING, which a direct INTEGER off
	// the word gets wrong; clickhouse, outside the allowlist, is no hint and REFUSES. The refusal names the
	// tag text as the source type and ticket first (canonical order: id, ticket, token, total), then token
	// once ticket is overridden; the override (DECIMAL for a MySQL column the user knows fits, INTEGER or
	// STRING for a PostgreSQL one read with no dialect) is the remedy, and total, a plain int64, is INTEGER
	// in every subtest.
	refused := func(t *testing.T, err error, column string) {
		var u *cfqwire.UnmappedColumnTypeError
		if !errors.As(err, &u) || u.Table != "sequences" || u.Column != column || u.SourceType != "serial" {
			t.Fatalf("want a refusal of %s as serial, got %v", column, err)
		}
	}
	both := map[string]cfqcore.QsType{"ticket": cfqcore.QsType_DECIMAL, "token": cfqcore.QsType_STRING}
	t.Run("no dialect refuses", func(t *testing.T) {
		_, err := TableSchema(&fixtures.Sequence{})
		refused(t, err, "ticket")
		_, err = TableSchemaWithOverrides(&fixtures.Sequence{}, map[string]cfqcore.QsType{"ticket": cfqcore.QsType_INTEGER})
		refused(t, err, "token")
		s, err := TableSchemaWithOverrides(&fixtures.Sequence{}, both)
		if err != nil {
			t.Fatal(err)
		}
		if byName(s)["ticket"].QsType != cfqcore.QsType_DECIMAL || byName(s)["token"].QsType != cfqcore.QsType_STRING || byName(s)["total"].QsType != cfqcore.QsType_INTEGER {
			t.Fatalf("ticket=%v token=%v total=%v, want DECIMAL STRING INTEGER", byName(s)["ticket"].QsType, byName(s)["token"].QsType, byName(s)["total"].QsType)
		}
	})
	t.Run("mysql refuses", func(t *testing.T) {
		_, err := TableSchemaWithDialect(&fixtures.Sequence{}, "mysql", nil)
		refused(t, err, "ticket")
		_, err = TableSchemaWithDialect(&fixtures.Sequence{}, "mysql", map[string]cfqcore.QsType{"ticket": cfqcore.QsType_DECIMAL})
		refused(t, err, "token")
		s, err := TableSchemaWithDialect(&fixtures.Sequence{}, "mysql", both)
		if err != nil {
			t.Fatal(err)
		}
		if byName(s)["ticket"].QsType != cfqcore.QsType_DECIMAL || byName(s)["token"].QsType != cfqcore.QsType_STRING || byName(s)["total"].QsType != cfqcore.QsType_INTEGER {
			t.Fatalf("ticket=%v token=%v total=%v, want DECIMAL STRING INTEGER", byName(s)["ticket"].QsType, byName(s)["token"].QsType, byName(s)["total"].QsType)
		}
	})
	t.Run("postgres is no family: the Go kind decides", func(t *testing.T) {
		s, err := TableSchemaWithDialect(&fixtures.Sequence{}, "postgres", nil)
		if err != nil {
			t.Fatal(err)
		}
		if byName(s)["ticket"].QsType != cfqcore.QsType_INTEGER || byName(s)["token"].QsType != cfqcore.QsType_STRING || byName(s)["total"].QsType != cfqcore.QsType_INTEGER {
			t.Fatalf("ticket=%v token=%v total=%v, want INTEGER STRING INTEGER", byName(s)["ticket"].QsType, byName(s)["token"].QsType, byName(s)["total"].QsType)
		}
	})
	t.Run("an unknown dialect is no hint and refuses", func(t *testing.T) {
		// A name outside the closed allowlist decides nothing, so this is the no-dialect verdict.
		_, err := TableSchemaWithDialect(&fixtures.Sequence{}, "clickhouse", nil)
		refused(t, err, "ticket")
		s, err := TableSchemaWithDialect(&fixtures.Sequence{}, "clickhouse", both)
		if err != nil {
			t.Fatal(err)
		}
		if byName(s)["ticket"].QsType != cfqcore.QsType_DECIMAL || byName(s)["token"].QsType != cfqcore.QsType_STRING || byName(s)["total"].QsType != cfqcore.QsType_INTEGER {
			t.Fatalf("ticket=%v token=%v total=%v, want DECIMAL STRING INTEGER", byName(s)["ticket"].QsType, byName(s)["token"].QsType, byName(s)["total"].QsType)
		}
	})
}

func TestDDLFamilyIsAnchoredOnTheFirstWord(t *testing.T) {
	// The one DDL algorithm: argument lists stripped, the words up to the first stop word read whole and
	// case-insensitively, the FIRST word deciding. A whole-text or whole-sequence match admitted
	// BIGINT UNSIGNED NOT NULL into INTEGER and let a trailing constraint fail open, and TIMESTAMP WITH TIME
	// ZONE is a different first word from time. The serial cases read the ddlSerial family (the word's
	// verdict is the dialect hint's, in mapField), with serial_number as the whole-word control; the INT8
	// and int64 cases are the adapter's own 64-bit first words beside bigint.
	cases := []struct {
		in   string
		want ddlFamily
	}{
		{"BIGINT UNSIGNED NOT NULL", ddlUnsigned64},
		{"bigint(20) unsigned", ddlUnsigned64},
		{"time(6) with time zone", ddlTimeOfDay},
		{"TIMESTAMP WITH TIME ZONE", ddlNone},
		{"BIGINT UNSIGNED ZEROFILL", ddlUnsigned64},
		{"bigint(20) unsigned CONSTRAINT pk PRIMARY KEY", ddlUnsigned64},
		{"SERIAL", ddlSerial},
		{"serial NOT NULL AUTO_INCREMENT UNIQUE", ddlSerial},
		{"serial_number", ddlNone},
		{"INT8 UNSIGNED", ddlUnsigned64},
		{"int64 unsigned", ddlUnsigned64},
		{"int8", ddlNone}, // a signed 64-bit spelling alone: the Go kind decides
		{"time(6)", ddlTimeOfDay},
		{"TIME", ddlTimeOfDay},
		{"timetz", ddlTimeOfDay},
		{"  Time   Without  Time Zone ", ddlTimeOfDay},
		{"bigint unsigned", ddlUnsigned64},
		{"BIGINT(20) UNSIGNED", ddlUnsigned64},
		{"BIGINT ZEROFILL", ddlUnsigned64},
		{"bigint NOT NULL unsigned", ddlNone}, // unsigned after the stop word is not read
		{"UUID", ddlUUID},
		{"timestamp(6)", ddlNone},
		{"uuid_text", ddlNone},
		{"numeric(10, 2)", ddlNone},
		{"json", ddlNone},
		{"", ddlNone},
	}
	for _, c := range cases {
		if got := ddlFamilyOf(c.in); got != c.want {
			t.Errorf("ddlFamilyOf(%q) = %v, want %v", c.in, got, c.want)
		}
	}
	words := []struct {
		in   string
		want []string
	}{
		{"bigint(20) unsigned CONSTRAINT pk PRIMARY KEY", []string{"bigint", "unsigned"}},
		{"BIGINT UNSIGNED ZEROFILL", []string{"bigint", "unsigned", "zerofill"}},
		{"time(6) with time zone", []string{"time", "with", "time", "zone"}},
		{"int CHECK (x IN (1, 2))", []string{"int"}},
		{"", nil},
	}
	for _, c := range words {
		if got := ddlWords(c.in); !reflect.DeepEqual(got, c.want) {
			t.Errorf("ddlWords(%q) = %v, want %v", c.in, got, c.want)
		}
	}
	// The dialect verdict for the serial family: the hint is normalized to a CLOSED allowlist, the same
	// table in every language. "" is no dialect known (nil), and so is any name outside the allowlist
	// (clickhouse, a typo, whitespace); mysql and mariadb in any case, a mysql+ or mariadb+ driver
	// spelling and a dotted provider name containing mysql or mariadb (a substring test over a name that
	// holds a dot) are the unsigned SERIAL (false); postgres, postgresql, sqlite, sqlserver, mssql,
	// oracle, cockroachdb, the +<driver> forms of the FIVE SQLAlchemy names only (sqlserver+x and
	// cockroachdb+x are no hint) and the dotted provider names containing postgresql, sqlserver, sqlite or
	// oracle are allowlisted other dialects where the word is no family and the Go kind decides (true).
	// One case per spelling.
	hints := []struct {
		dialect string
		want    *bool
	}{
		{"", nil},
		{" ", nil},
		{"mysq", nil},
		{"clickhouse", nil},
		{"mongodb", nil},
		{"mongodb+srv", nil},
		{"sqlserver+pyodbc", nil},
		{"cockroachdb+psycopg2", nil},
		{"mysqlx", nil},
		{"postgresqlx", nil},
		{"mysql", boolPtr(false)},
		{"MySQL", boolPtr(false)},
		{"mariadb", boolPtr(false)},
		{"MariaDB", boolPtr(false)},
		{"mysql+pymysql", boolPtr(false)},
		{"mariadb+pymysql", boolPtr(false)},
		{"MariaDB+mariadbconnector", boolPtr(false)},
		{"Pomelo.EntityFrameworkCore.MySql", boolPtr(false)},
		{"postgres", boolPtr(true)},
		{"postgresql", boolPtr(true)},
		{"sqlite", boolPtr(true)},
		{"sqlserver", boolPtr(true)},
		{"mssql", boolPtr(true)},
		{"oracle", boolPtr(true)},
		{"cockroachdb", boolPtr(true)},
		{"postgresql+psycopg2", boolPtr(true)},
		{"postgres+asyncpg", boolPtr(true)},
		{"sqlite+pysqlite", boolPtr(true)},
		{"mssql+pyodbc", boolPtr(true)},
		{"oracle+cx_oracle", boolPtr(true)},
		{"Npgsql.EntityFrameworkCore.PostgreSQL", boolPtr(true)},
		{"Contoso.MyPostgreSQLFork.Provider", boolPtr(true)}, // the dotted substring test: it contains postgresql
	}
	for _, h := range hints {
		got := serialMapsUnder(h.dialect)
		if (got == nil) != (h.want == nil) || (got != nil && *got != *h.want) {
			t.Errorf("serialMapsUnder(%q) = %v, want %v", h.dialect, got, h.want)
		}
	}
}

func boolPtr(b bool) *bool { return &b }

func TestLineOrParagraphSeparatorInAColumnNameIsWrittenRaw(t *testing.T) {
	// No column name is refused: a name holding U+2028 is emitted like any other, and ToJSON
	// (cfqwire.Marshal with its post-pass) writes the character raw, never as a backslash-u escape. A
	// struct tag is a compile-time literal and this file spells the code point by number, never as an
	// escape, so the model is built at run time with reflect.StructOf; GORM parses it like any struct.
	sep := string(rune(0x2028))
	model := reflect.New(reflect.StructOf([]reflect.StructField{
		{Name: "ID", Type: reflect.TypeOf(int64(0)), Tag: `gorm:"primaryKey"`},
		{Name: "Marker", Type: reflect.TypeOf(""), Tag: reflect.StructTag(`gorm:"column:a` + sep + `b"`)},
	})).Interface()
	s, err := TableSchema(model)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(names(s), ","); got != "id,a"+sep+"b" {
		t.Fatalf("order = %q", got)
	}
	wire, err := ToJSON(s)
	if err != nil {
		t.Fatal(err)
	}
	// The provenance source is the struct type's text, which quotes the tag and so holds an escaped
	// separator of its own; only the column's name member is held to the raw form.
	if !strings.Contains(string(wire), `"name":"a`+sep+`b"`) || strings.Contains(string(wire), `"name":"a\`+"u2028"+`b"`) {
		t.Fatalf("the separator must be written raw: %s", wire)
	}
}

func TestOverridesResolveEveryRefusal(t *testing.T) {
	s, err := TableSchemaWithOverrides(&fixtures.Attachment{}, map[string]cfqcore.QsType{"content": cfqcore.QsType_STRING})
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(names(s), ","); got != "id,content,external_ref,label,meta,price" {
		t.Fatalf("order = %s", got)
	}
	if byName(s)["content"].QsType != cfqcore.QsType_STRING {
		t.Fatalf("content qsType = %v", byName(s)["content"].QsType)
	}
}

// A type:uuid tag is the one documented exception: it maps to STRING with no override.
func TestUuidTypeTagMapsToString(t *testing.T) {
	s, err := TableSchemaWithOverrides(&fixtures.Attachment{}, map[string]cfqcore.QsType{"content": cfqcore.QsType_STRING})
	if err != nil {
		t.Fatal(err)
	}
	if byName(s)["external_ref"].QsType != cfqcore.QsType_STRING {
		t.Fatalf("external_ref qsType = %v, want STRING", byName(s)["external_ref"].QsType)
	}
	if *byName(s)["external_ref"].Nullable != true {
		t.Fatal("external_ref has no not null tag, so it is nullable")
	}
}

func TestNonPointerWithoutNotNullTagIsNullable(t *testing.T) {
	s, err := TableSchema(&fixtures.Counter{})
	if err != nil {
		t.Fatal(err)
	}
	cols := byName(s)
	if *cols["value"].Nullable != true {
		t.Fatalf("value nullable = %v, want true: GORM does not infer NOT NULL from the Go type", *cols["value"].Nullable)
	}
	if *cols["id"].Nullable != false {
		t.Fatalf("id nullable = %v, want false: primary keys are never nullable", *cols["id"].Nullable)
	}
	if *s.Name != "counters" || (*s.PrimaryKey)[0] == nil || *(*s.PrimaryKey)[0] != "id" {
		t.Fatalf("table %q pk %v", *s.Name, s.PrimaryKey)
	}
}

func TestEmbeddedStructIsFlattenedWithPrefix(t *testing.T) {
	s, err := TableSchema(&fixtures.Invoice{})
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(names(s), ","); got != "id,total_amount,total_currency" {
		t.Fatalf("order = %s", got)
	}
	if byName(s)["total_amount"].QsType != cfqcore.QsType_DECIMAL {
		t.Fatalf("total_amount qsType = %v", byName(s)["total_amount"].QsType)
	}
}

func TestParseErrorIsWrapped(t *testing.T) {
	_, err := TableSchema(42)
	if err == nil || !strings.HasPrefix(err.Error(), "cfqgorm: parse int: ") {
		t.Fatalf("err = %v", err)
	}
}

func TestGormDataTypeJSONMapsToJSONAndTypeTagTextStaysIgnored(t *testing.T) {
	s, err := TableSchema(&fixtures.Document{})
	if err != nil {
		t.Fatal(err)
	}
	cols := byName(s)
	if cols["payload"].QsType != cfqcore.QsType_JSON || cols["meta"].QsType != cfqcore.QsType_STRING {
		t.Fatalf("payload=%v meta=%v, want JSON STRING", cols["payload"].QsType, cols["meta"].QsType)
	}
}

func TestSerialRefusedByTheKindNamesTheKind(t *testing.T) {
	refusal := func(t *testing.T, err error, column, source string) {
		t.Helper()
		var u *cfqwire.UnmappedColumnTypeError
		if !errors.As(err, &u) || u.Table != "serial_counters" || u.Column != column || u.SourceType != source {
			t.Fatalf("err = %v, want a refusal of %s with source type %q", err, column, source)
		}
	}
	t.Run("postgres: the kind is the cause", func(t *testing.T) {
		_, err := TableSchemaWithDialect(&fixtures.SerialCounter{}, "postgres", nil)
		refusal(t, err, "hits", "uint64")
		want := `unmapped column type: table "serial_counters", column "hits", source type "uint64"`
		if err.Error() != want {
			t.Fatalf("Error() = %q, want %q", err.Error(), want)
		}
		_, err = TableSchemaWithDialect(&fixtures.SerialCounter{}, "postgres", map[string]cfqcore.QsType{"hits": cfqcore.QsType_DECIMAL})
		refusal(t, err, "payload", "bytes")
		s, err := TableSchemaWithDialect(&fixtures.SerialCounter{}, "postgres", map[string]cfqcore.QsType{"hits": cfqcore.QsType_DECIMAL, "payload": cfqcore.QsType_STRING})
		if err != nil {
			t.Fatal(err)
		}
		if byName(s)["hits"].QsType != cfqcore.QsType_DECIMAL || byName(s)["payload"].QsType != cfqcore.QsType_STRING {
			t.Fatalf("hits=%v payload=%v", byName(s)["hits"].QsType, byName(s)["payload"].QsType)
		}
	})
	t.Run("mysql: the word is the cause", func(t *testing.T) {
		_, err := TableSchemaWithDialect(&fixtures.SerialCounter{}, "mysql", nil)
		refusal(t, err, "hits", "serial")
		_, err = TableSchemaWithDialect(&fixtures.SerialCounter{}, "mysql", map[string]cfqcore.QsType{"hits": cfqcore.QsType_DECIMAL})
		refusal(t, err, "payload", "serial")
	})
	t.Run("no dialect and an unknown name: the word is the cause", func(t *testing.T) {
		_, err := TableSchema(&fixtures.SerialCounter{})
		refusal(t, err, "hits", "serial")
		_, err = TableSchemaWithDialect(&fixtures.SerialCounter{}, "clickhouse", nil)
		refusal(t, err, "hits", "serial")
	})
}
