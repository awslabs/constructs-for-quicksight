# @cfq/adapter-common

What `@cfq/adapter-prisma`, `@cfq/adapter-drizzle` and `@cfq/adapter-typeorm` share: the refusal
error `UnmappedColumnTypeError` (message `unmapped column type: table "<t>", column "<c>", source
type "<s>"`), `toJSON` with its `TableSchemaJson` wire form, and `canonicalOrder` (primary key
columns first, in key order, then the rest sorted by name, ordinal, by UTF-16 code unit: the `<`
operator's native order, the same order as Java's `String.compareTo` and .NET's
`StringComparer.Ordinal`; not `localeCompare`, which folds case and accents, and not a code-point
compare). It is a plain package, not jsii; `@cfq/core` stays the only jsii package the adapters depend on.
