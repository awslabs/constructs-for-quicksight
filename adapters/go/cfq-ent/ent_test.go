// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package cfqent

import (
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"

	"entgo.io/ent"
	"github.com/awslabs/constructs-for-quicksight-go/cfqcore"
	"github.com/awslabs/constructs-for-quicksight/adapters/go/cfq-ent/fixtures/schema"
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
	s, err := TableSchema(schema.InventoryItem{})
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

func TestProvenanceNamesAdapterAndSchemaType(t *testing.T) {
	s, err := TableSchema(schema.InventoryItem{})
	if err != nil {
		t.Fatal(err)
	}
	if *s.Provenance.Adapter != "cfq-ent" || *s.Provenance.Source != "schema.InventoryItem" {
		t.Fatalf("provenance = %q / %q", *s.Provenance.Adapter, *s.Provenance.Source)
	}
}

func TestImplicitIdIsPrependedAndIsThePrimaryKey(t *testing.T) {
	s, err := TableSchema(schema.InventoryItem{})
	if err != nil {
		t.Fatal(err)
	}
	if names(s)[0] != "id" || byName(s)["id"].QsType != cfqcore.QsType_INTEGER || *byName(s)["id"].Nullable {
		t.Fatalf("id column = %+v", byName(s)["id"])
	}
	if len(*s.PrimaryKey) != 1 || *(*s.PrimaryKey)[0] != "id" {
		t.Fatalf("primary key = %v", s.PrimaryKey)
	}
}

func TestColumnsAreInCanonicalOrderAndAreStorageNames(t *testing.T) {
	// Zone (capital Z) sorts right after the primary key; 📦_count (UTF-16 D83D DCE6) sorts second to
	// last and ﬁll_pct (FB01) last under cfqwire.Order. The names are the StorageKeys, not the field
	// names fill_pct and box_count: adapters emit the storage name; ent exposes both.
	s, err := TableSchema(schema.InventoryItem{})
	if err != nil {
		t.Fatal(err)
	}
	want := "id,Zone,in_stock,quantity_on_hand,received_at,sku,status,unit_price,weight_kg,📦_count,ﬁll_pct"
	if got := strings.Join(names(s), ","); got != want {
		t.Fatalf("order = %s, want %s", got, want)
	}
	if byName(s)["fill_pct"] != nil || byName(s)["box_count"] != nil || byName(s)["zone"] != nil {
		t.Fatalf("a field name leaked past its StorageKey: %v", names(s))
	}
}

func TestBytesIsRefusedFirstInCanonicalOrder(t *testing.T) {
	_, err := TableSchema(schema.Attachment{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) {
		t.Fatalf("want UnmappedColumnTypeError, got %v", err)
	}
	want := `unmapped column type: table "attachments", column "content", source type "[]byte"`
	if err.Error() != want {
		t.Fatalf("Error() = %q, want %q", err.Error(), want)
	}
}

func TestJSONMapsToJSONOnceContentIsOverridden(t *testing.T) {
	// A field the ORM itself types as JSON (field.JSON, TypeJSON) maps to the QuickSight JSON type, as
	// the Python and TypeScript adapters map their JSON types; the bytes column is what still refuses.
	s, err := TableSchemaWithOverrides(schema.Attachment{}, map[string]cfqcore.QsType{"content": cfqcore.QsType_STRING})
	if err != nil {
		t.Fatal(err)
	}
	cols := byName(s)
	if cols["meta"].QsType != cfqcore.QsType_JSON || !*cols["meta"].Nullable {
		t.Fatalf("meta = %v nullable=%v, want JSON nullable", cols["meta"].QsType, *cols["meta"].Nullable)
	}
	if cols["external_ref"].QsType != cfqcore.QsType_STRING || cols["content"].QsType != cfqcore.QsType_STRING {
		t.Fatalf("external_ref=%v content=%v, want STRING STRING", cols["external_ref"].QsType, cols["content"].QsType)
	}
}

func TestOverridesAreKeyedByTheStorageKey(t *testing.T) {
	// The field is raw_content, the StorageKey is content. An override keyed by the field name names
	// no column and is REFUSED before any column is mapped; one keyed by the storage key clears the
	// type refusal.
	_, err := TableSchemaWithOverrides(schema.Attachment{}, map[string]cfqcore.QsType{
		"raw_content": cfqcore.QsType_STRING,
		"meta":        cfqcore.QsType_STRING,
	})
	want := `overrides name columns that are not in table "attachments": raw_content`
	var u *cfqwire.UnmappedColumnTypeError
	if err == nil || err.Error() != want || errors.As(err, &u) {
		t.Fatalf("err = %v, want the plain error %q", err, want)
	}
	s, err := TableSchemaWithOverrides(schema.Attachment{}, map[string]cfqcore.QsType{
		"content": cfqcore.QsType_STRING,
		"meta":    cfqcore.QsType_STRING,
	})
	if err != nil {
		t.Fatal(err)
	}
	if byName(s)["content"].QsType != cfqcore.QsType_STRING {
		t.Fatalf("content qsType = %v", byName(s)["content"].QsType)
	}
}

// The documented exception: a TypeUUID field maps to STRING with no override.
func TestUUIDMapsToString(t *testing.T) {
	s, err := TableSchemaWithOverrides(schema.Attachment{}, map[string]cfqcore.QsType{
		"content": cfqcore.QsType_STRING,
		"meta":    cfqcore.QsType_STRING,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(names(s), ","); got != "id,content,external_ref,meta" {
		t.Fatalf("order = %s", got)
	}
	if byName(s)["external_ref"].QsType != cfqcore.QsType_STRING {
		t.Fatalf("external_ref qsType = %v, want STRING", byName(s)["external_ref"].QsType)
	}
	if !*byName(s)["external_ref"].Nullable {
		t.Fatal("external_ref is Optional, so the column is nullable")
	}
}

func TestMixinFieldsExplicitIdStorageKeyAndTableAnnotation(t *testing.T) {
	// The explicit id field is named id and stored as oid: ent finds the id by field NAME, so the primary
	// key is the storage name oid, no phantom id column is added, and the mixin's created_at comes along.
	s, err := TableSchema(schema.Note{})
	if err != nil {
		t.Fatal(err)
	}
	if *s.Name != "sticky_notes" {
		t.Fatalf("table = %q", *s.Name)
	}
	if got := strings.Join(names(s), ","); got != "oid,created_at,note_body" {
		t.Fatalf("order = %s", got)
	}
	if len(*s.PrimaryKey) != 1 || *(*s.PrimaryKey)[0] != "oid" {
		t.Fatalf("primary key = %v, want [oid]", s.PrimaryKey)
	}
	if byName(s)["oid"].QsType != cfqcore.QsType_INTEGER || *byName(s)["oid"].Nullable {
		t.Fatalf("oid column = %+v", byName(s)["oid"])
	}
	if byName(s)["created_at"].QsType != cfqcore.QsType_DATETIME {
		t.Fatalf("created_at qsType = %v", byName(s)["created_at"].QsType)
	}
}

func TestUnknownOverrideKeyIsRefused(t *testing.T) {
	// A known key (sku) is not listed; the unknown ones are, in canonical UTF-16 order (a Go map has
	// no order): Zzz (Z is 0x5A) before zzz.
	_, err := TableSchemaWithOverrides(schema.InventoryItem{}, map[string]cfqcore.QsType{
		"sku": cfqcore.QsType_STRING,
		"zzz": cfqcore.QsType_STRING,
		"Zzz": cfqcore.QsType_STRING,
	})
	want := `overrides name columns that are not in table "inventory_items": Zzz, zzz`
	if err == nil || err.Error() != want {
		t.Fatalf("err = %v, want %q", err, want)
	}
}

func TestUnsigned64IsRefused(t *testing.T) {
	// Rule for every adapter: TypeUint64 overflows the signed 64-bit INTEGER and is refused with
	// ent's name for the type; so is the platform-width TypeUint, 64 bits on every platform ent
	// targets; Uint32 maps like every narrower integer. The canonical order is id, reading, small, wide.
	_, err := TableSchema(schema.Meter{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Column != "reading" || u.SourceType != "uint64" {
		t.Fatalf("want a refusal of reading as uint64, got %v", err)
	}
	_, err = TableSchemaWithOverrides(schema.Meter{}, map[string]cfqcore.QsType{"reading": cfqcore.QsType_STRING})
	if !errors.As(err, &u) || u.Column != "wide" || u.SourceType != "uint" {
		t.Fatalf("want a refusal of wide as uint, got %v", err)
	}
	s, err := TableSchemaWithOverrides(schema.Meter{}, map[string]cfqcore.QsType{
		"reading": cfqcore.QsType_STRING,
		"wide":    cfqcore.QsType_STRING,
	})
	if err != nil {
		t.Fatal(err)
	}
	if byName(s)["small"].QsType != cfqcore.QsType_INTEGER {
		t.Fatalf("small qsType = %v, want INTEGER", byName(s)["small"].QsType)
	}
}

func TestUniqueEdgeWithoutBoundFieldIsRefused(t *testing.T) {
	// Pet's unique inverse edge owner has no .Field(...): ent puts a foreign-key column on pets that
	// Fields() does not list, so the adapter refuses rather than omit a real column.
	_, err := TableSchema(schema.Pet{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Table != "pets" || u.Column != "owner" || !strings.HasPrefix(u.SourceType, "edge ") {
		t.Fatalf("want a refusal of the edge owner on pets, got %v", err)
	}
	if _, err := TableSchema(schema.Owner{}); err != nil {
		t.Fatalf("Owner's non-unique edge puts its column on pets, not owners: %v", err)
	}
}

func TestNillableWithoutOptionalIsNotNullable(t *testing.T) {
	s, err := TableSchema(schema.Note{})
	if err != nil {
		t.Fatal(err)
	}
	if *byName(s)["note_body"].Nullable {
		t.Fatal("note_body is Nillable but not Optional: the database column is NOT NULL")
	}
}

func TestLineOrParagraphSeparatorInAColumnNameIsWrittenRaw(t *testing.T) {
	// A StorageKey holding U+2028 is emitted like any other name, and ToJSON (cfqwire.Marshal with its
	// post-pass) writes the character raw, never as a backslash-u escape.
	sep := string(rune(0x2028))
	s, err := TableSchema(schema.Separated{})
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
	if !strings.Contains(string(wire), `"name":"a`+sep+`b"`) || strings.Contains(string(wire), "\\"+"u2028") {
		t.Fatalf("the separator must be written raw: %s", wire)
	}
}

func TestInlineUniqueInverseEdgeWithoutBoundFieldIsRefused(t *testing.T) {
	// The two inline self-referencing orders put the unique edge in two places. Node's
	// edge.To("children").From("parent").Unique() is an inverse builder whose own descriptor is the
	// unique inverse parent, caught by the top-level check; Tree's
	// edge.To("parent").Unique().From("children") is an inverse builder whose own descriptor is the
	// non-unique children and whose Ref is the unique assoc parent, caught only by the ed.Ref branch.
	// Both are refused by the name parent; Folder and Branch bind the same two shapes with
	// .Field("parent_id") and are accepted with parent_id as an ordinary nullable INTEGER column.
	_, err := TableSchema(schema.Node{})
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Table != "nodes" || u.Column != "parent" || u.SourceType != "edge Node (unique, no bound field)" {
		t.Fatalf("want a refusal of the inline inverse edge parent on nodes, got %v", err)
	}
	_, err = TableSchema(schema.Tree{})
	if !errors.As(err, &u) || u.Table != "trees" || u.Column != "parent" || u.SourceType != "edge Tree (unique, no bound field)" {
		t.Fatalf("want a refusal of the unique assoc parent reached through Ref on trees, got %v", err)
	}
	for _, bound := range []ent.Interface{schema.Folder{}, schema.Branch{}} {
		s, err := TableSchema(bound)
		if err != nil {
			t.Fatalf("%T binds its inline edge to parent_id and must be accepted: %v", bound, err)
		}
		if got := strings.Join(names(s), ","); got != "id,name,parent_id" {
			t.Fatalf("%T order = %q", bound, got)
		}
		if byName(s)["parent_id"].QsType != cfqcore.QsType_INTEGER || !*byName(s)["parent_id"].Nullable {
			t.Fatalf("%T parent_id = %+v, want a nullable INTEGER", bound, byName(s)["parent_id"])
		}
	}
}

func TestDefaultTableNameIsPluralSnakeCase(t *testing.T) {
	if got := defaultTableName("InventoryItem"); got != "inventory_items" {
		t.Fatalf("defaultTableName = %q", got)
	}
}

func duplicateRefusal(t *testing.T, err error, table, column, source string) {
	t.Helper()
	var u *cfqwire.UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Table != table || u.Column != column || u.SourceType != source {
		t.Fatalf("err = %v, want a refusal of %s.%s with source type %q", err, table, column, source)
	}
}

func TestTwoFieldsOnOneStorageColumnAreRefused(t *testing.T) {
	_, err := TableSchema(schema.Doubled{})
	duplicateRefusal(t, err, "doubled", "status", "column mapped by more than one field: first, second")
}

func TestMixinAndOwnFieldOnOneStorageColumnAreRefused(t *testing.T) {
	_, err := TableSchema(schema.Shadowed{})
	duplicateRefusal(t, err, "shadowed", "created_at", "column mapped by more than one field: created_at, stamp")
}

func TestFieldStoredAsIdBesideTheImplicitIdIsRefused(t *testing.T) {
	_, err := TableSchema(schema.Masked{})
	duplicateRefusal(t, err, "masked", "id", "column mapped by more than one field: ident, implicit id")
}

func TestDuplicateColumnIsRefusedBeforeOverrideKeys(t *testing.T) {
	_, err := TableSchemaWithOverrides(schema.Doubled{}, map[string]cfqcore.QsType{"zzz": cfqcore.QsType_STRING})
	duplicateRefusal(t, err, "doubled", "status", "column mapped by more than one field: first, second")
}
