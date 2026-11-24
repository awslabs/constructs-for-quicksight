// Package fixtures holds the GORM models the cfqgorm tests parse. InventoryItem is the model behind
// adapters/testdata/expected/inventory_item.json; the others exercise refusals and GORM rules.
package fixtures

import "time"

// InventoryItem carries the golden's three unusual column names as STORAGE names through column:
// tags: Zone (mixed case; the default naming strategy would write zone), ﬁll_pct (begins with U+FB01;
// it would write fill_pct) and 📦_count (begins with U+1F4E6; it would write box_count). The Go field
// names stay ASCII identifiers; the adapter emits the DBName GORM resolved from the tag. The Status
// comment is the golden's description, seven parts in order: Lifecycle, the no-break space U+00A0, state,
// the form feed U+000C, the control U+001F, the line separator U+2028, ACTIVE,RETIRED. A struct tag is a
// quoted literal that reflect.StructTag.Get runs through strconv.Unquote, so the four characters are BYTE
// escapes (the two UTF-8 bytes of U+00A0 as \xc2\xa0, the form feed as \x0c, U+001F as \x1f and the
// three UTF-8 bytes of U+2028 as \xe2\x80\xa8), never a backslash-u escape, which a document tool would
// materialize.
type InventoryItem struct {
	ID             int64    `gorm:"primaryKey"`
	Zone           string   `gorm:"column:Zone;not null"`
	FillPct        *float64 `gorm:"column:ﬁll_pct"`
	BoxCount       *int32   `gorm:"column:📦_count"`
	SKU            string   `gorm:"column:sku;not null"`
	QuantityOnHand int32    `gorm:"not null"`
	UnitPrice      float64  `gorm:"not null"`
	WeightKg       *float64
	InStock        bool      `gorm:"not null"`
	ReceivedAt     time.Time `gorm:"not null"`
	Status         string    `gorm:"not null;comment:Lifecycle\xc2\xa0state\x0c\x1f\xe2\x80\xa8ACTIVE,RETIRED"`
}

// Attachment: bytes is refused; ExternalRef carries the one type tag that is read, uuid, which maps
// to STRING; Meta, Label and Price carry type tags whose DDL text is IGNORED, so they map by Go kind
// (STRING, STRING, DECIMAL). RawContent's column is content (the naming strategy would write
// raw_content), so the refusal and the overrides key are proven to be the STORAGE name GORM
// resolved, never the Go field name.
type Attachment struct {
	ID          int64    `gorm:"primaryKey"`
	RawContent  []byte   `gorm:"column:content;not null"`
	ExternalRef [16]byte `gorm:"type:uuid"`
	Meta        string   `gorm:"type:json"`
	Label       string   `gorm:"type:varchar(255);not null"`
	Price       float64  `gorm:"type:decimal(10,2);not null"`
}

// Counter: no tags at all, so GORM reports its column as nullable.
type Counter struct {
	ID    int64
	Value int32
}

// Meter: an unsigned 64-bit field is refused (it overflows QuickSight's signed 64-bit INTEGER) by its Go
// KIND, whatever a size: tag says and whatever GORM sizes it: Plain is a uint (64-bit on every platform in
// scope), Reading a plain uint64, Sized a uint64 whose size:32 tag makes GORM report Size 32; all three
// are refused. A uint32 is INTEGER like every narrower integer. A uintptr is refused too; it has a fixture
// of its own, Pointer, because GORM may not parse a struct that holds one.
type Meter struct {
	ID      int64  `gorm:"primaryKey"`
	Plain   uint   `gorm:"not null"`
	Reading uint64 `gorm:"not null"`
	Sized   uint64 `gorm:"size:32;not null"`
	Small   uint32 `gorm:"not null"`
}

// Pointer: a uintptr field, the third unsigned 64-bit kind the adapter refuses.
type Pointer struct {
	ID   int64   `gorm:"primaryKey"`
	Wide uintptr `gorm:"not null"`
}

// Clock: a type:time(6) tag marks a time-of-day storage type, read only to refuse (the (6) argument list
// is stripped and the first word decides under the anchored word-prefix rule); Go has no time-only type,
// so time.Time with the tag is the shape a GORM model uses for a TIME column.
type Clock struct {
	ID      int64     `gorm:"primaryKey"`
	OpensAt time.Time `gorm:"column:opens_at;type:time(6)"`
}

// Odometer: a type:bigint unsigned tag on a signed int64 marks an unsigned 64-bit storage type and is
// refused with the tag text as the source type (first word bigint, unsigned anywhere before the first stop
// word, the (20) argument list stripped), in either case spelling; Total, a plain int64, is INTEGER.
type Odometer struct {
	ID       int64 `gorm:"primaryKey"`
	Reading  int64 `gorm:"type:bigint unsigned;not null"`
	Rollover int64 `gorm:"type:BIGINT(20) UNSIGNED;not null"`
	Total    int64 `gorm:"not null"`
}

// Sequence: a type:serial tag is a word that means two types, MySQL's and MariaDB's SERIAL (BIGINT UNSIGNED NOT NULL
// AUTO_INCREMENT UNIQUE, unsigned 64-bit) and PostgreSQL's serial (a signed 32-bit auto-increment), so the adapter
// judges it by the dialect name the caller passes, normalized to a closed allowlist: refused with the tag text as the
// source type under mysql, with no dialect and under a name outside the allowlist; under postgres or another
// allowlisted dialect the word is NO family and the Go kind decides, so Ticket (int64) is INTEGER and Token (string,
// the same tag) is STRING there, the two kinds behind one word that tell a fall-through from a direct INTEGER; Total,
// a plain int64, is INTEGER.
type Sequence struct {
	ID     int64  `gorm:"primaryKey"`
	Ticket int64  `gorm:"type:serial;not null"`
	Token  string `gorm:"type:serial;not null"`
	Total  int64  `gorm:"not null"`
}

// SerialCounter: a type:serial tag on a kind the table refuses by itself. Under an allowlisted non-MySQL
// dialect (postgres) the word is no family, so the refusal of Hits names the Go kind (uint64) and the
// refusal of Payload names GORM's data type (bytes); under mysql, with no dialect and under a name outside
// the allowlist the word is the cause and the source type reads serial.
type SerialCounter struct {
	ID      int64  `gorm:"primaryKey"`
	Hits    uint64 `gorm:"type:serial;not null"`
	Payload []byte `gorm:"type:serial"`
}

// rawJSON is a Go type that tells GORM its column is JSON through the GormDataType hook, as
// gorm.io/datatypes.JSON does, without the dependency.
type rawJSON []byte

func (rawJSON) GormDataType() string { return "json" }

// Document: Payload is typed as JSON by its Go type's hook and maps to JSON; Meta carries only the DDL
// text type:json on a string and stays STRING.
type Document struct {
	ID      int64 `gorm:"primaryKey"`
	Payload rawJSON
	Meta    string `gorm:"type:json"`
}

type Money struct {
	Amount   float64 `gorm:"not null"`
	Currency string  `gorm:"not null"`
}

// Invoice embeds Money with a prefix; GORM flattens it to total_amount and total_currency.
type Invoice struct {
	ID    int64 `gorm:"primaryKey"`
	Total Money `gorm:"embedded;embeddedPrefix:total_"`
}
