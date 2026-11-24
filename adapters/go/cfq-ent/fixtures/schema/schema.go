// Package schema holds the ent schemas the cfqent tests read. InventoryItem is the schema behind
// adapters/testdata/expected/inventory_item.json; the others exercise refusals and ent rules.
package schema

import (
	"database/sql/driver"
	"fmt"

	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
)

// fixtureUUID stands in for a UUID library type so the fixtures add no dependency. field.UUID takes a
// driver.Valuer, but ent v0.14.1's uuidBuilder.Descriptor() checks the Go type against
// field.ValueScanner (driver.Valuer plus sql.Scanner) and sets Descriptor.Err when Scan is missing,
// which the adapter would surface as `cfqent: field external_ref: ...` before any type mapping; so
// Scan is implemented too (a pointer receiver satisfies the check, which admits *T as well as T).
type fixtureUUID [16]byte

func (u fixtureUUID) Value() (driver.Value, error) { return u[:], nil }

func (u *fixtureUUID) Scan(src any) error {
	b, ok := src.([]byte)
	if !ok || len(b) != len(u) {
		return fmt.Errorf("fixtureUUID: cannot scan %T", src)
	}
	copy(u[:], b)
	return nil
}

// InventoryItem carries the golden's three unusual column names as STORAGE names through StorageKey:
// Zone (mixed case), ﬁll_pct (begins with U+FB01) and 📦_count (begins with U+1F4E6); the ent field
// names themselves stay ASCII identifiers, and the adapter emits StorageKey, never Name, where both
// are set (ent exposes both). The status comment is the golden's description, seven parts in order:
// Lifecycle, the no-break space U+00A0, state, the form feed U+000C, the control U+001F, the line
// separator U+2028, ACTIVE,RETIRED, each spelled by code point (a Comment is a run-time string),
// never as a backslash-u escape.
type InventoryItem struct{ ent.Schema }

func (InventoryItem) Fields() []ent.Field {
	return []ent.Field{
		field.String("zone").StorageKey("Zone"),
		field.Float("fill_pct").StorageKey("ﬁll_pct").Optional(),
		field.Int32("box_count").StorageKey("📦_count").Optional(),
		field.String("sku").NotEmpty(),
		field.Int32("quantity_on_hand"),
		field.Float("unit_price"),
		field.Float("weight_kg").Optional(),
		field.Bool("in_stock"),
		field.Time("received_at"),
		field.String("status").Comment("Lifecycle" + string(rune(0xA0)) + "state" + string(rune(0x0C)) + string(rune(0x1F)) + string(rune(0x2028)) + "ACTIVE,RETIRED"),
	}
}

// Attachment: bytes is refused and JSON maps to JSON; external_ref is the UUID exception that maps to STRING.
// The bytes field is raw_content with StorageKey content, so the refusal and the overrides key are
// proven to be the StorageKey, never the field name.
type Attachment struct{ ent.Schema }

func (Attachment) Fields() []ent.Field {
	return []ent.Field{
		field.Bytes("raw_content").StorageKey("content"),
		field.UUID("external_ref", fixtureUUID{}).Optional(),
		field.JSON("meta", map[string]string{}).Optional(),
	}
}

// TimeMixin contributes a field through Mixin(); Note has an explicit id whose StorageKey is oid, so
// the primary key is oid and no phantom id column appears (ent finds the id by field NAME).
type TimeMixin struct{ ent.Schema }

func (TimeMixin) Fields() []ent.Field {
	return []ent.Field{field.Time("created_at")}
}

type Note struct{ ent.Schema }

func (Note) Mixin() []ent.Mixin { return []ent.Mixin{TimeMixin{}} }

func (Note) Fields() []ent.Field {
	return []ent.Field{
		field.Int64("id").StorageKey("oid"),
		field.String("body").StorageKey("note_body").Nillable(),
	}
}

func (Note) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "sticky_notes"}}
}

// Meter: an unsigned 64-bit field is refused (it overflows QuickSight's signed 64-bit INTEGER), and
// so is the platform-width uint, which is 64 bits wide on every platform ent targets; a uint32 is
// INTEGER like every narrower integer.
type Meter struct{ ent.Schema }

func (Meter) Fields() []ent.Field {
	return []ent.Field{
		field.Uint64("reading"),
		field.Uint32("small"),
		field.Uint("wide"),
	}
}

// Owner and Pet: Pet's unique inverse edge "owner" is not bound with .Field(...), so ent adds a
// foreign-key column to the pets table that Pet.Fields() does not list; the adapter refuses it.
type Owner struct{ ent.Schema }

func (Owner) Fields() []ent.Field { return []ent.Field{field.String("name")} }

func (Owner) Edges() []ent.Edge { return []ent.Edge{edge.To("pets", Pet.Type)} }

type Pet struct{ ent.Schema }

func (Pet) Fields() []ent.Field { return []ent.Field{field.String("name")} }

func (Pet) Edges() []ent.Edge {
	return []ent.Edge{edge.From("owner", Owner.Type).Ref("pets").Unique()}
}

// Separated: a StorageKey holding U+2028 (the Unicode line separator) is a name like any other; the
// adapter emits it and cfqwire.Marshal writes it raw. The code point is spelled by number, never as
// a backslash-u escape; a StorageKey is a run-time string, so the fixture can carry it where a
// struct tag could not.
type Separated struct{ ent.Schema }

func (Separated) Fields() []ent.Field {
	return []ent.Field{field.Int("marker").StorageKey("a" + string(rune(0x2028)) + "b")}
}

// Node and Folder: the self-referencing INLINE inverse. Node's
// edge.To("children", Node.Type).From("parent").Unique() is an inverse builder whose OWN descriptor is
// the unique inverse parent (its Ref is the children assoc), so the adapter's top-level check sees it;
// ent adds a foreign-key column for it to the nodes table that Fields() does not list, so the adapter
// refuses it by the inverse's name. Folder binds the same shape with .Field("parent_id") to a declared
// field, so nothing is missing and nothing is refused.
type Node struct{ ent.Schema }

func (Node) Fields() []ent.Field { return []ent.Field{field.String("name")} }

func (Node) Edges() []ent.Edge {
	return []ent.Edge{edge.To("children", Node.Type).From("parent").Unique()}
}

type Folder struct{ ent.Schema }

func (Folder) Fields() []ent.Field {
	return []ent.Field{field.String("name"), field.Int("parent_id").Optional()}
}

func (Folder) Edges() []ent.Edge {
	return []ent.Edge{edge.To("children", Folder.Type).From("parent").Unique().Field("parent_id")}
}

// Tree and Branch: the OTHER inline order, the one the adapter's ed.Ref branch exists for. Tree's
// edge.To("parent", Tree.Type).Unique().From("children") is an inverse builder whose own descriptor is
// the NON-unique inverse children and whose Ref is the unique assoc parent, with no .Field(...); ent
// adds the foreign-key column for parent to the trees table, Fields() does not list it, and only a read
// of ed.Ref sees it, so the adapter refuses it by the assoc's name. Branch binds the same shape with
// .Field("parent_id") on the assoc, so nothing is missing and nothing is refused.
type Tree struct{ ent.Schema }

func (Tree) Fields() []ent.Field { return []ent.Field{field.String("name")} }

func (Tree) Edges() []ent.Edge {
	return []ent.Edge{edge.To("parent", Tree.Type).Unique().From("children")}
}

type Branch struct{ ent.Schema }

func (Branch) Fields() []ent.Field {
	return []ent.Field{field.String("name"), field.Int("parent_id").Optional()}
}

func (Branch) Edges() []ent.Edge {
	return []ent.Edge{edge.To("parent", Branch.Type).Unique().Field("parent_id").From("children")}
}

// Doubled: two fields stored in one column. ent's code generation would reject the schema; the adapter
// runs without it and refuses the duplicate naming both fields.
type Doubled struct{ ent.Schema }

func (Doubled) Fields() []ent.Field {
	return []ent.Field{
		field.String("first").StorageKey("status"),
		field.Int("second").StorageKey("status"),
	}
}

func (Doubled) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "doubled"}}
}

// Shadowed: a mixin field and an own field stored in the same column.
type Shadowed struct{ ent.Schema }

func (Shadowed) Mixin() []ent.Mixin { return []ent.Mixin{TimeMixin{}} }

func (Shadowed) Fields() []ent.Field {
	return []ent.Field{field.Time("stamp").StorageKey("created_at")}
}

func (Shadowed) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "shadowed"}}
}

// Masked: no field is named id, so ent adds an implicit integer id column, and a declared field is
// stored as id as well.
type Masked struct{ ent.Schema }

func (Masked) Fields() []ent.Field {
	return []ent.Field{field.String("ident").StorageKey("id")}
}

func (Masked) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "masked"}}
}
