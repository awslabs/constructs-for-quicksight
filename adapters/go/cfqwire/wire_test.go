// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package cfqwire

import (
	"bytes"
	"errors"
	"os"
	"reflect"
	"testing"

	"github.com/aws/jsii-runtime-go"
	"github.com/awslabs/constructs-for-quicksight-go/cfqcore"
)

func TestOrderPutsPrimaryKeyFirstThenSortsTheRest(t *testing.T) {
	got := Order([]string{"weight_kg", "sku", "id", "in_stock", "status"}, []string{"id"})
	want := []string{"id", "in_stock", "sku", "status", "weight_kg"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Order = %v, want %v", got, want)
	}
}

func TestOrderKeepsCompositeKeyOrderAndIsUtf16(t *testing.T) {
	// Z is 0x5A, _ is 0x5F, a is 0x61, é is U+00E9: uppercase, underscore, lowercase, non-ASCII BMP.
	// Then the pair that tells UTF-16 code-unit order from code-point order: U+1F4E6 (the emoji) is
	// the surrogate pair D83D DCE6 in UTF-16, so it sorts BEFORE U+FB01 (the fi ligature, one code
	// unit); strings.Compare (bytewise UTF-8, which is code-point order: F0 9F 93 A6 after EF AC 81)
	// puts it after, so a bare strings.Compare fails this test.
	got := Order([]string{"b", "Zeta", "ﬁll", "📦", "écart", "a", "tenant_id", "item_id", "_under"}, []string{"tenant_id", "item_id"})
	want := []string{"tenant_id", "item_id", "Zeta", "_under", "a", "b", "écart", "📦", "ﬁll"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Order = %v, want %v", got, want)
	}
}

func TestOrderIgnoresAKeyNameNotAmongTheNames(t *testing.T) {
	got := Order([]string{"b", "a"}, []string{"ghost", "a"})
	want := []string{"a", "b"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Order = %v, want %v", got, want)
	}
}

func TestOrderKeepsARepeatedKeyNameOnce(t *testing.T) {
	got := Order([]string{"a", "b"}, []string{"a", "a"})
	want := []string{"a", "b"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Order = %v, want %v", got, want)
	}
}

func TestLessUTF16IsCodeUnitOrder(t *testing.T) {
	// The comparator alone: a prefix sorts first, equal strings are not less, and the surrogate
	// pair sorts below FB01.
	cases := []struct {
		a, b string
		less bool
	}{
		{"a", "ab", true},
		{"ab", "a", false},
		{"a", "a", false},
		{"📦", "ﬁ", true},
		{"ﬁ", "📦", false},
		{"Zeta", "alpha", true},
	}
	for _, c := range cases {
		if got := lessUTF16(c.a, c.b); got != c.less {
			t.Errorf("lessUTF16(%q, %q) = %v, want %v", c.a, c.b, got, c.less)
		}
	}
}

func TestErrorMessageNamesTableColumnAndSourceType(t *testing.T) {
	var err error = &UnmappedColumnTypeError{Table: "attachments", Column: "content", SourceType: "bytes"}
	want := `unmapped column type: table "attachments", column "content", source type "bytes"`
	if err.Error() != want {
		t.Fatalf("Error() = %q, want %q", err.Error(), want)
	}
	var u *UnmappedColumnTypeError
	if !errors.As(err, &u) || u.Column != "content" {
		t.Fatalf("errors.As failed or wrong column: %+v", u)
	}
}

func col(name string, typ cfqcore.QsType, nullable bool, desc string) *cfqcore.ColumnSchema {
	c := &cfqcore.ColumnSchema{Name: jsii.String(name), QsType: typ, Nullable: jsii.Bool(nullable)}
	if desc != "" {
		c.Description = jsii.String(desc)
	}
	return c
}

func TestMarshalKeyOrderAndOptionalKeys(t *testing.T) {
	s := &cfqcore.TableSchema{
		Name: jsii.String("t"),
		Columns: &[]*cfqcore.ColumnSchema{
			col("id", cfqcore.QsType_INTEGER, false, ""),
			col("note", cfqcore.QsType_STRING, true, "free text"),
		},
		PrimaryKey: &[]*string{jsii.String("id")},
		Provenance: &cfqcore.TableSchemaProvenance{Adapter: jsii.String("cfq-gorm"), Source: jsii.String("a.B")},
	}
	got, err := Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"name":"t","columns":[{"name":"id","qsType":"INTEGER","nullable":false},` +
		`{"name":"note","qsType":"STRING","nullable":true,"description":"free text"}],` +
		`"primaryKey":["id"],"provenance":{"adapter":"cfq-gorm","source":"a.B"}}`
	if string(got) != want {
		t.Fatalf("Marshal =\n%s\nwant\n%s", got, want)
	}
}

func TestMarshalOmitsEmptyPrimaryKeyAndAbsentProvenance(t *testing.T) {
	s := &cfqcore.TableSchema{
		Name:       jsii.String("v"),
		Columns:    &[]*cfqcore.ColumnSchema{col("x", cfqcore.QsType_BOOLEAN, true, "")},
		PrimaryKey: &[]*string{},
	}
	got, err := Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"name":"v","columns":[{"name":"x","qsType":"BOOLEAN","nullable":true}]}`
	if string(got) != want {
		t.Fatalf("Marshal = %s, want %s", got, want)
	}
}

// Nullable is always written, and unset means nullable. A struct whose Nullable is nil is written
// as true, never as false and never omitted.
func TestMarshalWritesUnsetNullableAsTrue(t *testing.T) {
	s := &cfqcore.TableSchema{
		Name:    jsii.String("u"),
		Columns: &[]*cfqcore.ColumnSchema{{Name: jsii.String("x"), QsType: cfqcore.QsType_STRING}},
	}
	got, err := Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"name":"u","columns":[{"name":"x","qsType":"STRING","nullable":true}]}`
	if string(got) != want {
		t.Fatalf("Marshal = %s, want %s", got, want)
	}
}

// The writers of every language must agree byte for byte: the golden's non-ASCII names are written as
// raw UTF-8 and <, > and & are left alone (json.Marshal would write them as backslash-u escapes of
// 003c, 003e and 0026, which Jackson and the .NET writer do not; that is why the Go writer is a
// json.Encoder with SetEscapeHTML(false)). Each language's writer has this same test with the same
// expected bytes.
func TestMarshalWritesNonASCIIAndHTMLCharactersRaw(t *testing.T) {
	s := &cfqcore.TableSchema{
		Name: jsii.String("inventory_items"),
		Columns: &[]*cfqcore.ColumnSchema{
			col("📦_count", cfqcore.QsType_INTEGER, true, ""),
			col("ﬁll_pct", cfqcore.QsType_DECIMAL, true, ""),
			col("a<b&c", cfqcore.QsType_STRING, true, ""),
		},
	}
	got, err := Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"name":"inventory_items","columns":[{"name":"📦_count","qsType":"INTEGER","nullable":true},` +
		`{"name":"ﬁll_pct","qsType":"DECIMAL","nullable":true},{"name":"a<b&c","qsType":"STRING","nullable":true}]}`
	if string(got) != want {
		t.Fatalf("Marshal =\n%s\nwant\n%s", got, want)
	}
	if got[len(got)-1] == '\n' {
		t.Fatal("Marshal must not end in json.Encoder's trailing newline")
	}
}

// The one escape rule on the controls: the five short forms as themselves (Go 1.22 writes backspace
// and form feed as the short forms; earlier Go wrote them as hex escapes, which is one reason the
// module floor is 1.22), every other C0 control as a backslash, u and four LOWERCASE hex digits, and
// U+007F and the no-break space U+00A0 RAW. Every character is spelled by code point, and the expected
// escapes are assembled from two halves so that no backslash-u sequence sits in this source.
func TestMarshalEscapesControlsWithLowercaseHex(t *testing.T) {
	controls := "a\b\f\n\r\t" + string(rune(0x01)) + string(rune(0x1F)) + string(rune(0x7F)) + string(rune(0xA0)) + "z"
	s := &cfqcore.TableSchema{
		Name:    jsii.String("c"),
		Columns: &[]*cfqcore.ColumnSchema{col("x", cfqcore.QsType_STRING, true, controls)},
	}
	got, err := Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"name":"c","columns":[{"name":"x","qsType":"STRING","nullable":true,"description":"a` +
		`\b\f\n\r\t` + "\\" + "u0001" + "\\" + "u001f" + string(rune(0x7F)) + string(rune(0xA0)) + `z"}]}`
	if string(got) != want {
		t.Fatalf("Marshal =\n%s\nwant\n%s", got, want)
	}
}

// encoding/json escapes U+2028 and U+2029 (the Unicode line and paragraph separators) as backslash-u
// sequences whatever SetEscapeHTML says, so Marshal runs a post-pass that restores the two escapes to
// the raw characters wherever an EVEN number of backslashes precedes the escape. The odd case is
// content: a column name holding a literal backslash followed by the text u2028 is encoded as a
// doubled backslash plus u2028, which the post-pass leaves alone, so no name is corrupted. The code
// points are spelled by number and the escape texts are assembled from two halves so that no
// backslash-u sequence sits in this source.
func TestMarshalWritesLineAndParagraphSeparatorsRaw(t *testing.T) {
	line, paragraph := string(rune(0x2028)), string(rune(0x2029))
	literal := "c" + "\\" + "u2028d" // a backslash and the text u2028: content, not a separator
	s := &cfqcore.TableSchema{
		Name: jsii.String("l"),
		Columns: &[]*cfqcore.ColumnSchema{
			col("a"+line+"b"+paragraph+"e", cfqcore.QsType_STRING, true, "x"+line+"y"),
			col(literal, cfqcore.QsType_STRING, true, ""),
		},
	}
	got, err := Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"name":"l","columns":[{"name":"a` + line + `b` + paragraph + `e","qsType":"STRING","nullable":true,"description":"x` + line + `y"},` +
		`{"name":"c` + "\\" + "\\" + `u2028d","qsType":"STRING","nullable":true}]}`
	if string(got) != want {
		t.Fatalf("Marshal =\n%s\nwant\n%s", got, want)
	}
	if bytes.Contains(got, []byte("\\"+"u2028")) && !bytes.Contains(got, []byte("\\"+"\\"+"u2028d")) {
		t.Fatal("a separator escape survived the post-pass")
	}
}

// The post-pass alone, on the shapes the rule names (a Go raw string keeps every backslash, so `\\` below is two
// bytes): an escape whose own backslash is preceded by an EVEN number of backslashes is restored; a run of
// backslashes with an even count followed by the bare text u2028 is escaped content and is kept; U+2029 the
// same; text with no escape is unchanged.
func TestRestoreSeparatorsCountsPrecedingBackslashes(t *testing.T) {
	line, paragraph := string(rune(0x2028)), string(rune(0x2029))
	esc8, esc9 := "\\"+"u2028", "\\"+"u2029"
	cases := []struct{ in, want string }{
		{`"a` + esc8 + `b"`, `"a` + line + `b"`},               // zero preceding backslashes: restored
		{`"a` + esc9 + `b"`, `"a` + paragraph + `b"`},          // the paragraph separator the same
		{`"a\\` + esc8 + `b"`, `"a\\` + line + `b"`},           // an escaped backslash (two), then the escape: restored
		{`"a\\` + "u2028" + `b"`, `"a\\` + "u2028" + `b"`},     // an escaped backslash (two), then bare text: kept
		{`"a\\\\` + "u2028" + `b"`, `"a\\\\` + "u2028" + `b"`}, // two escaped backslashes (four), then bare text: kept
		{`"plain"`, `"plain"`},
	}
	for _, c := range cases {
		if got := string(restoreSeparators([]byte(c.in))); got != c.want {
			t.Errorf("restoreSeparators(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// The golden's status description, the seven parts in order: Lifecycle, the no-break space U+00A0,
// state, the form feed U+000C, the control U+001F, the line separator U+2028, ACTIVE,RETIRED, each
// spelled by code point. The form feed measures the short-form half of the escape rule (Go 1.22
// writes it as the two-character form) and the separator measures the post-pass (the encoder
// escapes it; restoreSeparators turns it back into the three raw bytes).
var goldenDescription = "Lifecycle" + string(rune(0xA0)) + "state" + string(rune(0x0C)) + string(rune(0x1F)) +
	string(rune(0x2028)) + "ACTIVE,RETIRED"

// The hand-built fixture must reproduce the shared golden BYTE FOR BYTE: this pins the wire form
// once, so the adapter tests only have to prove they build the same TableSchema. The golden is the
// compact wire form with no trailing newline, and neither side is reformatted, so a newline an
// editor appends to the file fails this test, by design. Zone, 📦_count and ﬁll_pct sit where UTF-16
// code-unit order puts them (second, second to last, last); the description holds the control (the
// only backslash-u in the output, lowercase) and the raw no-break space. The same test exists in
// Java and .NET with the same model.
func TestMarshalOfHandBuiltFixtureMatchesGolden(t *testing.T) {
	s := &cfqcore.TableSchema{
		Name: jsii.String("inventory_items"),
		Columns: &[]*cfqcore.ColumnSchema{
			col("id", cfqcore.QsType_INTEGER, false, ""),
			col("Zone", cfqcore.QsType_STRING, false, ""),
			col("in_stock", cfqcore.QsType_BOOLEAN, false, ""),
			col("quantity_on_hand", cfqcore.QsType_INTEGER, false, ""),
			col("received_at", cfqcore.QsType_DATETIME, false, ""),
			col("sku", cfqcore.QsType_STRING, false, ""),
			col("status", cfqcore.QsType_STRING, false, goldenDescription),
			col("unit_price", cfqcore.QsType_DECIMAL, false, ""),
			col("weight_kg", cfqcore.QsType_DECIMAL, true, ""),
			col("📦_count", cfqcore.QsType_INTEGER, true, ""),
			col("ﬁll_pct", cfqcore.QsType_DECIMAL, true, ""),
		},
		PrimaryKey: &[]*string{jsii.String("id")},
	}
	got, err := Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	golden, err := os.ReadFile("../../testdata/expected/inventory_item.json")
	if err != nil {
		t.Fatal(err)
	}
	if want := string(golden); string(got) != want {
		t.Fatalf("wire bytes differ from the golden:\n%s\n%s", got, want)
	}
	if bytes.Count(got, []byte("\\u")) != 1 || !bytes.Contains(got, []byte("\\"+"u001f")) || !bytes.Contains(got, []byte(string(rune(0xA0)))) {
		t.Fatalf("the description's control must be the one lowercase escape and the no-break space raw: %s", got)
	}
	if !bytes.Contains(got, []byte("\\"+"f")) || bytes.Contains(got, []byte{0x0C}) || !bytes.Contains(got, []byte(string(rune(0x2028)))) {
		t.Fatalf("the description's form feed must be its short form and the separator raw: %s", got)
	}
}
