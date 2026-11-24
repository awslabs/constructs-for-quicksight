// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Package cfqwire holds what the Go ORM adapters share: the refusal error, the canonical column
// order and the TableSchema wire JSON. It depends on the jsii-generated
// core package for the struct types and on nothing else, so neither adapter has to import the other.
package cfqwire

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"unicode/utf16"

	"github.com/awslabs/constructs-for-quicksight-go/cfqcore"
)

// UnmappedColumnTypeError is returned when a column's type has no QuickSight counterpart. The
// adapters never map such a column to STRING on the caller's behalf; the caller supplies the type
// through an overrides map or removes the column from the model it hands over.
type UnmappedColumnTypeError struct {
	Table      string
	Column     string
	SourceType string
}

func (e *UnmappedColumnTypeError) Error() string {
	return fmt.Sprintf("unmapped column type: table \"%s\", column \"%s\", source type \"%s\"",
		e.Table, e.Column, e.SourceType)
}

// Order returns the column names in canonical order: primary key columns first, in key order, then
// every other name sorted by name, ordinal, by UTF-16 code unit, ascending (native to Java's
// String.compareTo, .NET's StringComparer.Ordinal and JavaScript's <). The comparator is lessUTF16,
// never bare strings.Compare: Go's string order is bytewise on UTF-8, which is code-point order, and
// the two differ when a supplementary-plane character (a surrogate pair D800-DFFF in UTF-16) meets a
// BMP character above U+E000; the shared golden's emoji and ligature columns are that pair. Neither
// order folds case or consults a locale. A key name that is not among names is ignored and a repeated
// key name is kept once, the contract adapters/README.md states and the TypeScript reference follows. Adapters visit columns in this order so the first refusal is
// deterministic and the wire JSON is identical across languages.
func Order(names []string, primaryKey []string) []string {
	present := make(map[string]bool, len(names))
	for _, n := range names {
		present[n] = true
	}
	isKey := make(map[string]bool, len(primaryKey))
	out := make([]string, 0, len(names))
	for _, k := range primaryKey {
		// A key name that is not among names is ignored; a repeated key name is kept once.
		if present[k] && !isKey[k] {
			isKey[k] = true
			out = append(out, k)
		}
	}
	rest := make([]string, 0, len(names))
	for _, n := range names {
		if !isKey[n] {
			rest = append(rest, n)
		}
	}
	sort.SliceStable(rest, func(i, j int) bool { return lessUTF16(rest[i], rest[j]) })
	return append(out, rest...)
}

// lessUTF16 reports whether a sorts before b by UTF-16 code unit: the strings are encoded with
// utf16.Encode (an invalid rune becomes U+FFFD, as the encoder documents) and compared unit by unit,
// a shared prefix sorting first.
func lessUTF16(a, b string) bool {
	ua, ub := utf16.Encode([]rune(a)), utf16.Encode([]rune(b))
	for i := 0; i < len(ua) && i < len(ub); i++ {
		if ua[i] != ub[i] {
			return ua[i] < ub[i]
		}
	}
	return len(ua) < len(ub)
}

type wireColumn struct {
	Name        string `json:"name"`
	QsType      string `json:"qsType"`
	Nullable    bool   `json:"nullable"`
	Description string `json:"description,omitempty"`
}

type wireProvenance struct {
	Adapter string `json:"adapter"`
	Source  string `json:"source"`
}

type wireSchema struct {
	Name       string          `json:"name"`
	Columns    []wireColumn    `json:"columns"`
	PrimaryKey []string        `json:"primaryKey,omitempty"`
	Provenance *wireProvenance `json:"provenance,omitempty"`
}

// separatorEscapes maps the six-byte escape text encoding/json writes for U+2028 and U+2029 (a backslash,
// the letter u and four digits; spelled here in two halves so no backslash-u sequence sits in this source)
// to the raw UTF-8 bytes of the character (spelled by code point).
var separatorEscapes = map[string][]byte{
	"\\" + "u2028": []byte(string(rune(0x2028))),
	"\\" + "u2029": []byte(string(rune(0x2029))),
}

// restoreSeparators is the post-pass the one escape rule of the eight writers needs for Go:
// encoding/json escapes U+2028 and U+2029 unconditionally, whatever SetEscapeHTML says, and the rule
// wants them raw. Each escape is restored wherever an EVEN number of backslashes precedes it (zero: a
// plain escape; two: an escaped backslash and then the escape); an ODD count means the backslash that
// would open the escape is itself escaped content (the string held a literal backslash followed by the
// text u2028), so those bytes are left exactly as the encoder wrote them. The pass walks each run of
// backslashes once, so a doubled backslash never pairs with the escape's own.
func restoreSeparators(b []byte) []byte {
	out := make([]byte, 0, len(b))
	for i := 0; i < len(b); {
		if b[i] != '\\' {
			out = append(out, b[i])
			i++
			continue
		}
		run := i
		for run < len(b) && b[run] == '\\' {
			run++
		}
		count := run - i // consecutive backslashes starting at i
		if count%2 == 1 && run+5 <= len(b) {
			// the last backslash of an odd run opens an escape; the even ones before it are content
			if raw, ok := separatorEscapes["\\"+string(b[run:run+5])]; ok {
				out = append(out, b[i:run-1]...)
				out = append(out, raw...)
				i = run + 5
				continue
			}
		}
		out = append(out, b[i:run]...)
		i = run
	}
	return out
}

// Marshal writes the wire JSON with the fixed key order: name, columns (name, qsType,
// nullable, description), primaryKey, provenance. "qsType" is the wire key and the jsii member in one
// name (it was "type"; "type" is a Go reserved word). "nullable" is always written, and an unset
// (nil) nullable is written as true because unset means nullable; "description" only when present,
// "primaryKey" only when non-empty, "provenance" when present. The bytes meet the one escape rule of
// the eight writers, the same bytes the Java (Jackson with lowercase control escapes) and .NET
// (the hand-written encoder) writers produce: only the quote, the backslash and the C0 controls are
// escaped (the short forms as themselves, else a lowercase-hex escape, which is what encoding/json
// writes on Go 1.22), and everything else is raw: non-ASCII, <, > and & (which needs a json.Encoder
// with SetEscapeHTML(false) rather than json.Marshal, which has no switch for HTML escaping), the
// no-break space, and U+2028 and U+2029, which the encoder escapes unconditionally and
// restoreSeparators turns back into raw bytes. The Encoder's trailing newline is trimmed. No column
// name is refused anywhere.
func Marshal(s *cfqcore.TableSchema) ([]byte, error) {
	if s == nil {
		return nil, fmt.Errorf("cfqwire: nil TableSchema")
	}
	w := wireSchema{Name: deref(s.Name), Columns: []wireColumn{}}
	if s.Columns != nil {
		for _, c := range *s.Columns {
			w.Columns = append(w.Columns, wireColumn{
				Name:        deref(c.Name),
				QsType:      string(c.QsType),
				Nullable:    c.Nullable == nil || *c.Nullable,
				Description: deref(c.Description),
			})
		}
	}
	if s.PrimaryKey != nil {
		for _, k := range *s.PrimaryKey {
			w.PrimaryKey = append(w.PrimaryKey, deref(k))
		}
	}
	if s.Provenance != nil {
		w.Provenance = &wireProvenance{Adapter: deref(s.Provenance.Adapter), Source: deref(s.Provenance.Source)}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false) // json.Marshal would escape <, > and &; Jackson and the .NET writer do not
	if err := enc.Encode(w); err != nil {
		return nil, err
	}
	return restoreSeparators(bytes.TrimSuffix(buf.Bytes(), []byte("\n"))), nil
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
