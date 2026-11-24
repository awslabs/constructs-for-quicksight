// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Package cfqent reads an ent schema's field descriptors and emits a constructs-for-quicksight
// TableSchema. It needs no generated ent client and no database: the descriptors a schema's
// Fields() and Mixin() return carry the column names, types, nullability and comments.
package cfqent

import (
	"fmt"
	"reflect"
	"strings"

	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/field"
	"github.com/aws/jsii-runtime-go"
	"github.com/awslabs/constructs-for-quicksight-go/cfqcore"
	"github.com/awslabs/constructs-for-quicksight/adapters/go/cfqwire"
	"github.com/go-openapi/inflect"
)

// Adapter is the provenance adapter name this package writes.
const Adapter = "cfq-ent"

// TableSchema reads s's mixin and own fields and edges, adds ent's implicit integer id when the
// schema declares no field named id, and maps every column through the field.Type table. The first
// column, in canonical order, whose type is outside the table is refused with
// *cfqwire.UnmappedColumnTypeError; so is a unique edge with no bound field.
func TableSchema(s ent.Interface) (*cfqcore.TableSchema, error) {
	return TableSchemaWithOverrides(s, nil)
}

// TableSchemaWithOverrides is TableSchema with a QuickSight type per STORAGE column name; an entry
// wins over the mapping and over a type refusal of that column. A key that names no column of the
// table is refused with a plain error before any column is mapped.
func TableSchemaWithOverrides(s ent.Interface, overrides map[string]cfqcore.QsType) (*cfqcore.TableSchema, error) {
	if s == nil {
		return nil, fmt.Errorf("cfqent: nil schema")
	}
	rt := reflect.Indirect(reflect.ValueOf(s)).Type()
	table := tableName(rt.Name(), s.Annotations())

	var descriptors []*field.Descriptor
	var edges []ent.Edge
	for _, m := range s.Mixin() {
		for _, f := range m.Fields() {
			descriptors = append(descriptors, f.Descriptor())
		}
		edges = append(edges, m.Edges()...)
	}
	for _, f := range s.Fields() {
		descriptors = append(descriptors, f.Descriptor())
	}
	edges = append(edges, s.Edges()...)

	// A unique edge not bound with .Field(...) makes ent add a foreign-key column to this table that
	// Fields() does not list: refused rather than silently omitted. A bound edge is covered by its field;
	// a non-unique edge puts its column on the other table. An inline .From(...) builder's own descriptor
	// is the inverse, so edge.To("children").From("parent").Unique() is caught at the top level; the Ref
	// branch is for the other inline order, edge.To("parent").Unique().From("children"), whose own
	// descriptor is the non-unique inverse and whose Ref is the unique assoc that owns the column.
	for _, e := range edges {
		ed := e.Descriptor()
		if ed.Unique && ed.Field == "" {
			return nil, &cfqwire.UnmappedColumnTypeError{Table: table, Column: ed.Name, SourceType: "edge " + ed.Type + " (unique, no bound field)"}
		}
		if ed.Ref != nil && ed.Ref.Unique && ed.Ref.Field == "" {
			return nil, &cfqwire.UnmappedColumnTypeError{Table: table, Column: ed.Ref.Name, SourceType: "edge " + ed.Type + " (unique, no bound field)"}
		}
	}

	byColumn := make(map[string]*field.Descriptor, len(descriptors)+1)
	names := make([]string, 0, len(descriptors)+1)
	var idField *field.Descriptor
	for _, d := range descriptors {
		if d.Err != nil {
			return nil, fmt.Errorf("cfqent: field %s: %w", d.Name, d.Err)
		}
		name := columnName(d)
		if first, dup := byColumn[name]; dup {
			// ent's code generation rejects this schema; the adapter runs without it, so two fields
			// stored in one column are refused here, naming both, never emitted twice or last-wins.
			return nil, &cfqwire.UnmappedColumnTypeError{Table: table, Column: name, SourceType: "column mapped by more than one field: " + first.Name + ", " + d.Name}
		}
		byColumn[name] = d
		names = append(names, name)
		if d.Name == "id" { // ent's rule: the id is the field NAMED id, whatever its StorageKey
			idField = d
		}
	}
	if idField == nil {
		if taken, dup := byColumn["id"]; dup {
			return nil, &cfqwire.UnmappedColumnTypeError{Table: table, Column: "id", SourceType: "column mapped by more than one field: " + taken.Name + ", implicit id"}
		}
		idField = &field.Descriptor{Name: "id", Info: &field.TypeInfo{Type: field.TypeInt, Ident: "int"}}
		byColumn["id"] = idField
		names = append(names, "id")
	}
	idColumn := columnName(idField)
	primaryKey := []string{idColumn}

	// No column name is refused: cfqwire.Marshal writes every name raw but the JSON control set.
	// Unknown override keys are refused, never ignored, before any column is mapped. A Go map has
	// no order, so the unknown keys are listed in canonical (UTF-16 code-unit) order.
	var unknown []string
	for key := range overrides {
		if _, known := byColumn[key]; !known {
			unknown = append(unknown, key)
		}
	}
	if len(unknown) > 0 {
		return nil, fmt.Errorf("overrides name columns that are not in table \"%s\": %s", table, strings.Join(cfqwire.Order(unknown, nil), ", "))
	}

	columns := make([]*cfqcore.ColumnSchema, 0, len(names))
	for _, name := range cfqwire.Order(names, primaryKey) {
		d := byColumn[name]
		typ, ok := overrides[name]
		if !ok {
			typ, ok = mapType(d.Info.Type)
		}
		if !ok {
			return nil, &cfqwire.UnmappedColumnTypeError{Table: table, Column: name, SourceType: d.Info.String()}
		}
		c := &cfqcore.ColumnSchema{
			Name:     jsii.String(name), // the storage name: StorageKey when set, else the field name
			QsType:   typ,
			Nullable: jsii.Bool(d.Optional && name != idColumn),
		}
		if d.Comment != "" {
			c.Description = jsii.String(d.Comment)
		}
		columns = append(columns, c)
	}
	pk := []*string{jsii.String(idColumn)}
	return &cfqcore.TableSchema{
		Name:       jsii.String(table),
		Columns:    &columns,
		PrimaryKey: &pk,
		Provenance: &cfqcore.TableSchemaProvenance{Adapter: jsii.String(Adapter), Source: jsii.String(rt.String())},
	}, nil
}

// ToJSON writes the TableSchema wire JSON.
func ToJSON(s *cfqcore.TableSchema) ([]byte, error) {
	return cfqwire.Marshal(s)
}

func columnName(d *field.Descriptor) string {
	if d.StorageKey != "" {
		return d.StorageKey
	}
	return d.Name
}

// mapType is the whole type table over ent's field.Type. TypeUUID is the documented
// exception to "no adapter guesses STRING": a UUID's canonical text form is unambiguous. TypeUint64
// and TypeUint (64-bit on every platform ent targets) are refused: they overflow QuickSight's signed
// 64-bit INTEGER (rule for every adapter); every narrower integer maps. TypeJSON is a column the ORM
// itself types as JSON and maps to JSON, as in every adapter.
func mapType(t field.Type) (cfqcore.QsType, bool) {
	switch {
	case t == field.TypeBool:
		return cfqcore.QsType_BOOLEAN, true
	case t == field.TypeTime:
		return cfqcore.QsType_DATETIME, true
	case t == field.TypeString || t == field.TypeEnum || t == field.TypeUUID:
		return cfqcore.QsType_STRING, true
	case t == field.TypeJSON:
		return cfqcore.QsType_JSON, true // the ORM itself types the column as JSON: the one rule of every adapter
	case t == field.TypeUint64 || t == field.TypeUint:
		return "", false
	case t.Integer():
		return cfqcore.QsType_INTEGER, true
	case t == field.TypeFloat32 || t == field.TypeFloat64:
		return cfqcore.QsType_DECIMAL, true
	}
	return "", false
}

// tableName honors an entsql.Annotation Table, else ent's default naming. The parameter has the
// static type of ent.Interface.Annotations(), []schema.Annotation.
func tableName(typeName string, annotations []schema.Annotation) string {
	for _, a := range annotations {
		switch v := a.(type) {
		case entsql.Annotation:
			if v.Table != "" {
				return v.Table
			}
		case *entsql.Annotation:
			if v != nil && v.Table != "" {
				return v.Table
			}
		}
	}
	return defaultTableName(typeName)
}

// defaultTableName is ent's default: the pluralized type name in snake_case.
func defaultTableName(typeName string) string {
	return inflect.Underscore(inflect.Pluralize(typeName))
}
