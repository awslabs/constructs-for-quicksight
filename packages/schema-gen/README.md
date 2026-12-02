# @cfq/schema-gen

Private code generator for `@cfq/core`: reads the public CloudFormation registry schemas for
`AWS::QuickSight::*` and emits the definition model, committed under `packages/core/src/generated/`;
and reads `functions-source.yaml`, the catalog of the public calculated-field function reference,
and emits `functions.json` and the `Fn` builders in `functions.ts` into `packages/core/src/expr/`.
Both outputs are drift-checked in CI.

## What it produces

Private package; nothing here ships. It writes two sets of files:

- `packages/core/src/generated/` from the public CloudFormation registry schemas for the
  `AWS::QuickSight::*` resource types listed in `src/types.ts`;
- `packages/core/src/expr/functions.json` and `functions.ts`, the pair rendered from
  `functions-source.yaml`: the catalog of the calculated-field functions (128, each with its
  argument shape, return type and reference page) and one static `Fn` builder per entry.
  `check:functions-drift` compares the committed pair with a regeneration.

- `model.ts`: one `interface` per registry property type (`KPIVisual`, `SheetDefinition`, the DataPrep v3
  `DataPrepConfiguration`, `TransformStep` and the `<Kind>Operation` structs its `<kind>Step` members
  name, ...), members camelCase and `readonly`, optional unless the schema lists them in `required`,
  plus one `<Short>Resource` interface per resource type built from its top-level properties. A map
  member carries a `@keyPattern` tag, and `@minProperties` and `@maxProperties` tags only where the
  schema states a bound; the validators enforce the key pattern on every key and the bounds on the
  entry count.
- `enums.ts`: one `enum` per enumerated string type, UPPER_SNAKE members, schema strings as values.
- `names.ts`: `MEMBER_NAMES` (camelCase -> CloudFormation name), `API_MEMBER_OVERRIDES` (struct ->
  camelCase member -> the API's spelling where it differs; `ScheduleFrequency.timeZone` -> `Timezone`),
  `API_RESHAPES` (resource -> the CloudFormation members the API request nests under one member; the
  Topic members under `Topic`, `CustomInstructions` beside it), `API_MEMBER_OVERRIDES_CFN` (the same
  overrides keyed by CloudFormation member names), `API_RESOURCE_ROOTS` (resource short name -> root
  struct), `API_SHAPE_WALK` (the struct-typed members that lead to an override or a reshape),
  `JSON_DOCUMENT_MEMBERS` (struct -> the CloudFormation names of its JSON-document members),
  `JSON_DOCUMENT_WALK` (the struct-typed members that lead to a struct that holds one),
  `VARIANT_TYPES`, `CONSTRAINT_VARIANTS`, and the interfaces `ApiReshape`, `ApiShapeEdge` and
  `ConstraintSet` that type four of them (`ApiShapeEdge` types both walks). The API-side tables are for `cli-input.json` only. A
  request writer needs four of them and nothing else: `API_RESOURCE_ROOTS`, `API_MEMBER_OVERRIDES_CFN`,
  `API_RESHAPES` and `API_SHAPE_WALK`. The overrides and reshapes come from the committed
  `api-names.json`; the roots and the walk come from the model that file is checked against. A writer
  that also spells the keys of a body, which `@cfq/core` does, needs the two document tables as well, so
  that it can leave a JSON document as it was given; they come from the model alone.
- `metadata.ts`: `RESOURCE_METADATA` (type name, primary identifier, read-only, create-only and
  write-only properties, required, the `Definition` type).
- `validators.ts`: one validator per struct, `(value, path?, resourceType?)`, and one per enum,
  `(value, path?)`, over PascalCase JSON, plus `validateResourceProperties(resourceType, properties)`
  and `validateDefinitionBody(resourceType, body)`.
- `index.ts` re-exports `model.ts` and `enums.ts` only; the other three are internal to `@cfq/core`.
  `@cfq/core` exports the directory as the jsii submodule `generated` (`@cfq/core.generated.KPIVisual`,
  Python `cfq_core.generated.KPIVisual`); hand-written core classes keep the root namespace.

`SCHEMA_VERSIONS.json` beside them records the URL, sha256 and fetch date of every schema used.

## Commands

    yarn workspace @cfq/schema-gen build            # compile the generator
    yarn workspace @cfq/schema-gen fetch            # download the schema of every listed type into schemas/ and write SCHEMA_VERSIONS.json
    yarn workspace @cfq/schema-gen generate         # regenerate packages/core/src/generated from schemas/
    yarn workspace @cfq/schema-gen generate --check # exit 1 if the committed output is stale (CI job schema-drift)
    yarn workspace @cfq/schema-gen generate:functions   # regenerate packages/core/src/expr/functions.json and functions.ts
    yarn workspace @cfq/schema-gen check:functions-drift  # exit 1 naming the file when either committed file is stale
    yarn workspace @cfq/schema-gen lint             # type-checks the sources and the tests
    yarn workspace @cfq/schema-gen test             # unit tests
    yarn workspace @cfq/schema-gen test:jsii        # compiles packages/core under jsii and inspects .jsii

`generate` and `generate --check` print one line of figures counted from the model, `measured: structs <n>
definition <n> hoisted <n> resource <n> enums <n> members <n> variants <n>`, whether or not the output is
current. The line is counts only: a rename, a type, a pattern or a constraint change moves none of them,
so an unchanged line does not show the model unchanged, and `generate --check` is the guard for that. A
schema refresh moves the counts, and the commit message quotes the new line. For each schema definition
the loader generated under another name (see Naming rules), a line `renamed: definition <Name> is
generated as <Name>Item` follows it; `tests/generate.test.ts` pins the lines the committed schemas print. For each entry of
`rename.definitions` (see Naming rules) a line `renamed: definition <Name> of <Resource> is generated as
<Generated>` follows those. A run that fails
once the loader knows the renames, in its merge and checks, the model build, a check or the emit,
ends its error message with the same `renamed:` lines when a definition was renamed, so a generated name
in the message can be traced to its schema name. The refusal of a rename itself, which names the clashing
definitions, is raised before any rename exists and carries no such line.

The CI jobs are `schema-gen-test` (build, test, test:jsii), `schema-drift` (`generate --check`, then
`check:functions-drift` over `functions.json` and `functions.ts` in `packages/core/src/expr/`, then
`generate`, then no file under `packages/core/src/generated` or `schemas/` may differ or be new) and
the manual `schema-refresh`. The CI `pacmak` job packages `@cfq/core` and `@cfq/cdk` for the js,
python, java, dotnet and go targets, lists every artifact by name and byte count, and fails when any
target fails.

## Picking up a QuickSight release

1. Run the manual CI job `schema-refresh` and read its diffstat, or run
   `yarn workspace @cfq/schema-gen fetch` and then `yarn workspace @cfq/schema-gen generate`
   locally. The job commits nothing.
2. If the generator refuses, its message names the definition and member. Resolve it by one of:
   - `overrides.json`: `add` defines a closed object that no schema has; the generator
     refuses an `add` whose name a schema now holds. `patch` deep-merges into a definition a schema
     has (`{ "<Definition>": { "properties": { "<Member>": { ... } } } }`), or, under the name
     `<Short>Resource`, into the properties of that one resource
     (`{ "<Short>Resource": { "<Member>": { ... } } }`; resource-level properties are not
     definitions). The generator refuses a `patch` that names neither, a non-object body, a
     resource member the resource does not have, and an array key (`required`, `enum`) that is not
     an array. A patch keyed through `patternProperties` must name a key the schema node holds, at
     every level the patch reaches (the definition, a map nested in a map, an inline map under a
     member through `properties` or `items`, a resource member): a key a refresh has since changed
     is refused as a stale patch, with its path and the schema's keys quoted. An object with no
     members and no key pattern admits the patch, which turns it into a map; one with members
     refuses it ("has members, not a key pattern", checked first, whatever the node's `type`),
     and so does anything that is not an object (an enum, an array, a `$ref`, another type, or a
     node with no `type` and no members: "is an enum, not an object", "is untyped, not an
     object"; an untyped node is not a map target) or a patch that names no keys. A patch filed
     under `<Short>Resource`, the name of the resource's root struct, is always a resource patch,
     and an `add` under that name is refused by the loader. A schema definition that carries that
     name is generated as `<Short>ResourceItem` (see Naming rules), and `overrides.json` names it
     so. A patch under `<Short>Resource` that names no property of the resource is refused, and the
     refusal adds where a patch meant for a renamed definition of that name is filed,
     `<Short>ResourceItem`, when a definition of that name was renamed. The loader checks that a
     patch names something, not what it replaces, so every leaf of the committed `patch` has a pin in
     `tests/override-patch-pins.test.ts`: the value the schema states and why the patch is still
     needed. A refresh that changes either fails there until the patch is reviewed. A merge of
     same-named definitions that the loader refuses, or a definition name jsii refuses, is resolved
     in the same file by `rename.definitions` (see Naming rules). A member whose schema node has no
     type is refused until `json` lists its path (see Naming rules);
   - `variants.json`: a new variant type (every member an optional `$ref` or a typed scalar, two or
     more members, no `required`, no `default` on a member); a definition whose description says it is
     a variant is one too. A renamed definition is listed under its generated name: an entry under the
     schema name `<Short>Resource` is refused as not a definition, and the refusal adds that the
     definition is generated as `<Short>ResourceItem`, and says to file it under that name
     only when that definition has a variant shape;
   - `api-names.json`: a member the API spells differently from CloudFormation, or a request body shaped
     differently from the resource's properties, transcribed from the type's API reference page. The
     generator refuses an entry that names a struct, member or resource the model does not have, an
     override that clashes with a real member, two members with one API spelling, and a `nestUnder`
     equal to an effective top-level key. An entry keyed by the schema name of a renamed struct is
     ambiguous (see Naming rules) and is refused unless its key is listed in the optional `rootStructKeys` array,
     the keys of the entries meant for the root struct. `applyApiShape` in `src/api-names.ts` is the reference
     transform from CloudFormation properties to the request body: one call at the root walks every
     nested struct. `applyApiShapeFromTables` is the same transform from the exported tables alone
     (`API_RESOURCE_ROOTS`, `API_MEMBER_OVERRIDES_CFN`, `API_RESHAPES`, `API_SHAPE_WALK`), which is
     what `@cfq/core` re-implements; it takes the resource short name (`Topic`, not
     `TopicResource`) and refuses an unknown one, and both refuse an output key written twice and
     any object below the root that is no plain object (a `Date`, a `Map`, a `Set`, a class
     instance), at a walked struct or not, naming its path.
     `tests/fixtures/api-shape-parity.json` holds the outputs, and the refusals, another
     implementation must reproduce. `names.ts` exports the override table twice, keyed by camelCase
     member names (`API_MEMBER_OVERRIDES`) and by CloudFormation names (`API_MEMBER_OVERRIDES_CFN`);
   - a pattern the generator refuses: it compiles every pattern with the `u` flag and never rewrites one. An identity escape such as `\_` is the usual cause. The message reads `invalid pattern on <label> (compiled with the u flag): <engine message>; replace the upstream pattern through overrides.json (patch: { ... })`. The patch it prints is the one that reaches the pattern and builds once `...` is replaced by a valid pattern. A map key pattern is compiled the same way and its label ends `(key pattern)`. One entry per form, with the patch shape it prints, shown spaced here; the generator prints it compact:
     - a definition member: `{ "<Definition>": { "properties": { "<Member>": { "pattern": "..." } } } }`;
     - a resource-level property: `{ "<Short>Resource": { "<Member>": { "pattern": "..." } } }`;
     - the items of an array member: the same patch with `"items": { "pattern": "..." }` in place of the pattern, one level down;
     - a member of an inline object (a hoisted type), definition form: `{ "<Definition>": { "properties": { "<Member>": { "properties": { "<Name>": { "pattern": "..." } } } } } }`; resource form: `{ "<Short>Resource": { "<Member>": { "properties": { "<Name>": { "pattern": "..." } } } } }`; an inline object inside another one adds one more `properties` level;
     - the value of a map that is its own definition (every committed map), and the items of that value: `{ "<MapDefinition>": { "patternProperties": { "<key>": { "pattern": "..." } } } }`, with `"items"` inside the key's entry for the items. A patch under `properties` for such a definition is accepted by the loader and refused by the builder;
     - the value of an inline map, under a definition member: `{ "<Definition>": { "properties": { "<Member>": { "patternProperties": { "<key>": { "pattern": "..." } } } } } }`; under a resource property: `{ "<Short>Resource": { "<Member>": { "patternProperties": { "<key>": { "pattern": "..." } } } } }`; nested in a map or under array items or an inline object's member: the same `patternProperties`, `items` and `properties` levels as the path needs;
     - the key pattern of a map that is its own definition, reached through `$ref`: no section edits a key in place (a patch merges and never removes the upstream key), so the refusal prints an `add` of a corrected copy and a `patch` that repoints every member referencing the map to it, `add: { "<MapDefinition>Fixed": { ..., "patternProperties": { "...": { ... } } } }, patch: { "<Definition>": { "properties": { "<Member>": { "$ref": "#/definitions/<MapDefinition>Fixed" } } } }`, with one entry for each referrer (definition members, array items, resource properties, another map definition's value) and the `...` key replaced by the corrected pattern. The printed copy is always a closed object (`type` `object`, `additionalProperties` `false`), whatever the upstream map states. The copy is `<MapDefinition>Fixed`, or `Fixed2`, `Fixed3`, ... when a definition already holds a different map under that name; when `<MapDefinition>Fixed` already holds this corrected map, the refusal says it is already added and prints only the `patch`;
     - a definition that `overrides.json` added (the corrected copy a key-pattern remedy printed, or any `add`): the loader refuses a `patch` on a name no schema holds, so a pattern refusal on the copy's own value prints `edit the pattern in its overrides.json add (edit the add body of "<Name>" to: { ... })`, the whole `add` body with the pattern already changed, instead of a patch. A key-pattern refusal whose referrer is an added copy prints, for that referrer, `edit the add body of "<Owner>" to repoint its $ref: { ... }`: the whole `add` body with the `$ref` already repointed, an edit of a reference and not of a pattern. When the added definition is a corrected copy of a schema map, the refusal also prints `, patch: { "<Map>": { "patternProperties": { "<key>": { "pattern": "..." } } } }` for the upstream map: put the same pattern in both, so the copy stays equal to the map and a later refresh reuses the copy while the map's shape is unchanged, instead of printing a second copy. The patch is keyed by the map's current key, so remove that patch when a refresh changes the key of "<Map>", or of a map nested in it; the loader refuses a `patternProperties` patch whose key the schema no longer holds, at any level, and names the stale patch. A refresh that changes only the map's description or bounds makes the copy differ from the map by design, and the next refusal prints a new copy. A key pattern that fails on a map `overrides.json` added gets the same `edit the add body` remedy, not a copy. A referrer inside a node the builder refuses on its own (an inline node with both `properties` and `patternProperties`, or an array node that also lists `properties`) is skipped and no line names it: no remedy for the map can make that node build, and the next build refuses it with its own message;
     - the key pattern of an inline map: it has no definition to replace, so the refusal says the remedy is a generator change with a red test first.
   - a generator change with a red test first, when the schema uses a shape the generator has never seen.
3. Commit `schemas/`, `SCHEMA_VERSIONS.json` and `packages/core/src/generated/` together, with the new
   definition counts in the message.

## Naming rules

- Members: CloudFormation PascalCase -> camelCase with acronyms lowered (`KPIVisual` -> `kpiVisual`,
  `VPCId` -> `vpcId`, `S3Source` -> `s3Source`). A run of capitals inside or at the end of a name folds
  too (`DataQAEnabledOption` -> `dataQaEnabledOption`, `ExportToCSVOption` -> `exportToCsvOption`).
  Members whose camelCase form is in any of jsii's four reserved-word sets (C#, Java, Python, Go;
  `src/reserved-words.ts`, a copy of the pinned jsii's lists kept equal to them by a test) get the
  suffix `Prop` (`From` -> `fromProp`, `Base` -> `baseProp`, `Type` -> `typeProp`, `Range` ->
  `rangeProp`; `Namespace` and `Operator` are renamed the same way). Every member's CloudFormation name is in `MEMBER_NAMES`, and a
  member whose name is not the trivial lower-first-letter form carries an `@cloudformation` JSDoc tag.
- Types: the schema's name. An inline object or enum is hoisted under its member's name
  (`ScheduleFrequency`, `RefreshOnDay`, `Interval`); a collision with an existing name is a refusal. Three
  names are resolved by a rename instead: a hoisted name that `rename.hoisted` in `overrides.json` sets, a schema
  definition named like a resource's root struct, and a definition that `rename.definitions` names apart for one
  resource, in the next three items. An `anyOf` or `allOf` is a refusal, and so is a `oneOf` on a member, on array
  items, on a map value or on the resource root: a wrapper variant struct built from a `oneOf` of objects would
  serialize one level too deep. A `oneOf` on a definition is read when it has one of two shapes (the item on
  definition `oneOf` below) and is refused otherwise. Map definitions
  (`PhysicalTableMap`) are inlined as `{ [key: string]: T }` and have no type of their own.
- The name of a hoisted type, `rename.hoisted`: an inline enum or object is hoisted under its member's name, and
  `overrides.json` can name it another way:
  `{ "rename": { "hoisted": { "SpaceResourceItem.ResourceType": "SpaceResourceType" } } }`.
  The key is the path of the member the type hangs from, in the form a refusal prints:
  the generated name of the definition or of the `<Short>Resource` root struct, then the member names, joined by
  dots. Every name after the first is a PascalCase member name: the type under array items or a map value has no
  member to take a name from, so a refusal prints its path ending in `items` or `values`
  (`anonymous type under an array or map cannot be named`), no entry can name it and nothing is hoisted below it, and
  the loader refuses a key that has `items`, `values` or any other name that is not PascalCase after the first. An
  entry tells a hoisted type apart from another type of its name. Two generated types of one name are a
  refusal. When both are hoisted types, or the other is a definition that an entry of `rename.definitions` named (a map
  definition is inlined and holds no name, so two hoisted types that share the name an entry gave one are two hoisted
  types), either can take another name, so the message names the fix for each, the entry to change for a type that has one and the
  entry to add for a type that has none (a definition's entry comes first), and says to rename the newer one,
  since renaming a published type changes its name for every user. When the other type is a definition the schemas name
  or a root struct, an entry can rename only the hoisted type: the message names that entry (the one to change when the type
  has one, the one to add when it has none), and says that renaming a hoisted type that is already published changes its name
  for every user and that the other way out is to name the definition or root struct apart in the generator, a change with a
  red test first, since no `overrides.json` entry renames either (`rename.definitions` takes an entry only where a merge
  is refused or jsii refuses a name). Every message names an entry the same way, by its key and the name it gives the
  type. A name an entry gives must be PascalCase and one jsii takes
  (an I followed by a capital reads as a behavioral interface); the loader refuses any other at the entry. The other
  kind is a type `@cfq/core` exports from its
  root namespace: jsii puts the generated submodule and the root namespace in one assembly, and C#, Java and Python
  code that imports both then sees two types of one name, so `SpaceResourceItem`'s inline `ResourceType` is
  `SpaceResourceType`, because `@cfq/core` exports a `ResourceType` of its own. `generate` does not read the root
  exports. `tests/hoisted-root-names.test.ts` and `tests/rename-hoisted-table.test.ts` read the committed
  `packages/core/API.md` and check that no name the generator invents takes a root export's name (a hoisted type,
  a resource's root struct, a definition generated as `<Short>ResourceItem` or named apart by `rename.definitions`)
  and that every entry is still needed: a root export holds its plain name, a generated type does, or jsii refuses it.
  This table renames hoisted types only. A root struct or `<Short>ResourceItem` name that a root export takes is
  changed in the generator, and a name `rename.definitions` gives is changed in its entry. The names the schemas give
  definitions are not the generator's to choose,
  and six of them already match a root export (`ColumnSchema`, `JoinType`, `ParameterControl`, `ParentDataSet`,
  `SheetControlLayout` and `SortDirection`); the first test lists them, so a seventh is a failed row and a reviewed
  edit. An entry that no hoisted type takes, because its member is no longer an inline type or its owner was
  renamed, is a refusal that names it. When a type hoisted from a member of that name has no entry, the entry was
  probably keyed wrongly (the owner is the generated name of the definition, `SpaceResourceItem` and not
  `SpaceResource`), and the refusal names the path it was probably meant to key and says to re-key it. When several
  entries end in that member name, the table does not say which one was meant (a stale entry can come before the
  mis-keyed one), so the refusal names the path once, lists every one of them and says to re-key one, since two entries
  re-keyed to one path would be one key written twice; the others are treated as entries with no such path. An entry with
  no such path is sent to the root exports before it is removed. The member may now be a
  definition, which keeps the plain name the entry kept off the type. If that name is a root export, nothing in
  `overrides.json` renames it: `rename.definitions` needs a merge refusal or a name jsii refuses, so the generator
  has to name it apart, a change with a red test first. The other way out is to accept the clash by adding the name
  to `SHARED_WITH_ROOT_EXPORT` in `tests/hoisted-root-names.test.ts`, which leaves the generated type public under
  the schema's name in every jsii language (`SpaceResourceType` would become `ResourceType`). Only a hoisted type is
  renamed here: a schema definition keeps the schema's name unless one of the next two items renames it.
- A schema definition named like a resource's root struct: the root struct is `<Short>Resource`, built from the
  resource's own properties, and a patch filed under that name is a patch to those properties. A definition
  of that name is generated as `<Short>ResourceItem` (`ROOT_CLASH_SUFFIX` in `src/load.ts`) and the root struct
  keeps its name. The loader makes the rename, so every `$ref` to the definition, in the schemas and in the
  bodies of `overrides.json`, follows it. The generated name is the one the other inputs use: a `patch` under
  `<Short>ResourceItem` is a definition patch, `variants.json` lists it so, and a struct key of
  `api-names.json` names it so (`<Short>Resource` stays the root struct's key). An `api-names.json` entry keyed
  by the schema name names the root struct, so it is refused when the root struct lacks that member, and
  that refusal adds that the schema definition is generated as `<Short>ResourceItem`
  when a renamed struct or enum carries the schema name, and says to file the entry under that name
  only when that struct has the member; a renamed map definition has no type, so its refusal is the
  plain one. When the definition is generated as a struct, an entry the root struct accepts under that
  key is refused as ambiguous, because it may have been written for the definition before the rename:
  rekey it to `<Short>ResourceItem` to rename members of the definition, or
  list the key in `rootStructKeys` for the root struct. A key listed there that no renamed struct makes
  ambiguous is refused as stale. The struct or enum carries
  the schema's name in an `@cloudformation <Name>` tag at the end of its doc block, and a refusal about
  the definition's members names the generated type. A refusal that points into the definition reads
  `/definitions/<Short>ResourceItem/...`, a location in the loaded document and not a key of the schema
  file. A map definition has no type of its own, so for it the
  generated name is only the key `overrides.json` and the `$ref`s use. The generated name must be free: the
  loader refuses a rename onto a name a schema definition already holds (name it apart in the generator, a
  change with a red test first) and onto a name `overrides.json` adds (rename the `add`), each time naming
  the resources whose schemas hold the names, and building the
  model refuses an inline object or enum that is hoisted under the same name, as it refuses every hoisted
  collision. A `renamed:` line for a definition the committed model already exports is a breaking API change:
  its CHANGELOG entry lands before the refresh commit does, because the exported type changes its name. The
  generated name holds across refreshes of the schemas and not across type additions: a refresh that adds a
  resource whose root struct has the name of an exported definition is what makes the loader rename it. Once
  the rename is committed, every later run prints the same line: its first appearance is the signal, and its
  persistence is normal.
- A definition named apart for one resource, `rename.definitions`: the loader merges the same-named definitions of
  the resources into one type, and two things can stop that. The definitions disagree in a way the merge refuses (a
  different `required` list, a different keyword, or a member that differs beyond its constraints), or jsii refuses the
  name (an I followed by a capital reads as a behavioral interface). `overrides.json` then names one resource's
  definition apart:
  `{ "rename": { "definitions": { "TopicV2": { "DataSetReference": "TopicV2DataSetReference" } } } }`, the resource's
  short name, the schema's name for the definition, and the name it is generated under. The loader makes the rename in that
  resource's document alone, before the definitions merge: the definition's key and every `$ref` to it there change, and
  the same-named definitions of the other resources keep their name and still merge. A definition of that resource that
  refers to the renamed one then differs from the same definition of the other resources, so it needs an entry of its own,
  and so does the one that refers to it in turn; a load that stops at one says which entry to add, all but one of them
  when every resource that holds the definition refers to a renamed one. The other inputs name
  the definition by the generated name, as they do for the root-struct rename. A `$ref` in a patch follows the entries of
  the resource the patch is applied to: the patch for a definition is applied to each resource's copy with that resource's
  entries, and the patch for `<Short>Resource` to that resource's properties with its own, so a reference written with the
  schema's name binds to the type that resource generates. A patch filed under the schema's name reaches only the resources
  that keep it, whether or not jsii accepts the name, so the loader refuses an entry whose schema name has a patch and
  whose generated name has none (add one, an empty patch when the copy needs none; when no resource keeps the schema's
  name, file the patch under the generated name of every holder that has none, since filing it under one would leave the
  other copies without it). The listing of `variants.json` is by one name in the same way: the
  loader refuses an entry whose schema name `variants.json` lists and whose generated name it does not, unless the copy is
  a variant on its own (its description says so, or its `oneOf` is read as one) or cannot be one (it has required members,
  fewer than two members, or a member that is neither a `$ref` nor a scalar, so listing its new name would be refused),
  and the refusal says to list the generated name too, or, when no resource keeps the schema's name, to list in its place
  the generated name of every holder that needs the listing. The struct or enum carries
  `@cloudformation <schema name>` at the end of its doc block, and `generate` prints this line for it:
  `renamed: definition <Name> of <Resource> is generated as <Generated>`. The loader refuses an entry that names a
  resource it does not load or a definition that resource's schema does not hold, a definition the root-struct rule
  already renames, and a name that a definition of any resource, a resource's root struct, an `overrides.json` `add` or
  another entry already holds, and a name that jsii refuses (an I followed by a capital). It also refuses an entry that is
  not needed, judged on the schemas as the whole table leaves them: the resources with an entry no longer hold the name,
  so the entry of a resource whose definition merges with the ones that keep it would split a shared type, and an entry
  that leaves those resources unable to merge with each other, or disagreeing on whether it is a variant, settles
  nothing (the refusal says which, and names the one that differs, when there is one). The entries are accepted in
  rounds, each reading the definitions with the renames of the entries
  accepted so far and no others, so an entry that only another entry makes needed is refused when that one is not
  needed itself: two definitions that refer to each other cannot keep each other's entries alive. Entries for every
  resource that holds a definition are refused too when jsii accepts its name, and so is the entry for a definition
  that no other resource holds whose name jsii accepts. When jsii refuses the name of a definition that several
  resources hold, none of them can keep it, so each is named apart: the entries are accepted when the definitions the
  resources hold differ, and refused when they agree, because naming one shared type apart in every resource would
  split it, and only a change in the generator can name it once. Resources that hold one name must also agree on whether
  it is a variant (the next item), so an entry that parts holders that disagree is needed like one for definitions that
  do not merge.
- A definition `oneOf`: the loader reads one of two shapes before the definitions merge, and neither needs an entry in
  `overrides.json` or `variants.json`, so the committed pins stay as the registry writes them. Shape A is an object with
  two or more members and no `required` of its own, whose `oneOf` branches are each `{ "required": ["<member>"] }`, name
  distinct members and together name every member (the shape of Agent's `CustomPromptInput`). It is generated as the
  same object without the `oneOf`, and as a variant, as if `variants.json` listed it. Shape B is a definition that is only
  a `oneOf` of closed objects with one required member each, with a description allowed beside it (the shape of
  ActionConnector's `AuthenticationMetadata`). It is generated as one closed object that holds the branches' members: a
  variant for two or more branches, and for one branch a plain struct whose member is required. A branch's `title` is
  dropped and the member's own node is kept. Any other `oneOf` on a definition is refused, and the refusal names the
  definition, the resource whose schema holds it, the two shapes and what this one does differently (a `required` list of
  its own, a member no branch names, a branch that holds a keyword besides the member, a branch that is not closed, and
  so on). A variant is a property of the generated type, so the resources that hold one name must agree on it. A
  definition is a variant when `variants.json` lists its name, which holds every resource that holds it, when its own
  description says so (the sentence "only one of the attributes can be non-null"), or when its `oneOf` is read as one.
  When one holder reads the `oneOf` as a variant or describes the definition as one and another holds it without either,
  the load is refused, naming the sides. Listing the name in `variants.json` settles it when every holder is exactly-one, and
  an entry of `rename.definitions` for one side otherwise. A definition that differs
  in more than one way is refused for the first, in this order: a difference of the definition as a whole, then of one
  branch (the branches are read as written), then a member that no branch names, then a member that two branches name.
  A mapped variant must still satisfy the variant rules that `variants.json` entries do, and is refused when it does not.
- A member that `overrides.json` lists under `json`, and whose schema node has no type, is the JSON-document kind: `any`
  in `model.ts`, passed through verbatim to `cli-input.json`, and checked for null at any depth. The list holds paths
  written like the keys of `rename.hoisted`, the owner and the member joined by a dot, with the name of each inline
  object between them: `{ "json": ["FlowResource.FlowDefinition", "KbTemplateConfiguration.Template"] }`. The registry
  writes such a member as `{}`, and the generator does not read that as "any JSON value" by itself: a member that a
  refresh brings in untyped must not become a public `any` unnoticed, so one that is not listed stops the run, and the
  refusal names the entry to add. A listed path whose member has a type now, or that names no member, stops it too,
  because a member generated as `any` that gains a type breaks the callers that pass another kind of value. The node
  may carry a description and no other keyword, in the schema or stated by one resource that shares the definition
  (`maxLength`, `pattern` and so on), since no validator can check a bound on a document; a listed member with one is
  refused, and the refusal names the member and the resource. The validators read a document for `null` and for nothing
  else, because CloudFormation refuses a null anywhere in a template. A `null` at the member itself and a `null` inside
  the document are refused alike, each at its own path with `null is not allowed in a JSON document`, whether the member
  is required or optional; only a required member that is left out is missing, in the words every other required member
  has. The walk enters each object once, by the first path in key order that reaches it: a subtree that two places share
  is read once and its nulls are refused at that first path, so the cost is one visit per object, and a document that
  holds itself ends the walk. Its doc block is the member's
  description, when its node has one, then the sentence "A JSON document: a null anywhere in it is refused, and nothing
  else in it is validated.", then the `@cloudformation` tag when the member's name differs from the schema's. The sentence
  is the member's own contract and says nothing of how a writer carries the document (`docs/limitations.md` does). It is
  one sentence, because jsii ends a summary at the first `;`, `.`, `?` or `!` that whitespace follows and a property table
  shows the summary alone. Only a member can be one: `{}` as array items, as a map value or as a whole definition, and a
  free-form arm of a variant, are refused whether or not a path is listed (a path for array items or a map value, such as
  `FlowResource.Batch.items`, is accepted in the list and refused at the node, and the refusal says that no entry can make it a
  document), and the jsii checks, the validator emitter and
  the emitter of `names.ts` refuse a model that holds a JSON document there, the last with
  `<Struct>.<Member>: a JSON document is a member type only`. The measured line counts the member's name and no struct
  or enum.
  `names.ts` says where the documents are, because the types that say so are erased at runtime: `JSON_DOCUMENT_MEMBERS`
  lists, per struct, the CloudFormation names of its JSON-document members, and `JSON_DOCUMENT_WALK` has the shape of
  `API_SHAPE_WALK` for the structs that hold one or reach one through struct, array and map members. The writers that
  respell the keys of a request body (`toApiBody` in `@cfq/core`) and of a template (`toCfnJson`) walk from the resource's
  root struct along those edges and write each document as it was given: the keys of a document are its own and no
  member's name, so none is respelled, a `null` in it is kept for the validators to refuse, and a value that is not plain
  JSON (a function, a symbol, a bigint, a number that is not finite, an undefined array entry, a `Date`, a `Map`, a class
  instance or a cycle) is refused with its path. A conversion that starts from no resource (`toApiJson` alone) knows no
  struct and respells a document like any other value, and so does a template or a request body that a construct builds
  with `toApiJson` and `applyApiShape`, which do not walk to the documents: a test in `@cfq/core` fails when the tables
  lead from the root of a resource that has a construct and the construct is not proven, and a construct for a resource
  that holds a document has to prove that both its template and its request body keep the document as it was given.
- Enum members: the value upper-cased with non-alphanumerics as `_`; a leading digit gets `V_`.
- Same-named definitions across the schemas are merged by member union; constraint keywords that
  differ per resource are kept per resource in `CONSTRAINT_VARIANTS` and applied by the validators when
  given a `resourceType`. The member's doc block lists them, one tag per keyword, each value with the resources that
  state it: `@minLength 0 for Brand, Space; 1 for Analysis, Dashboard`. The tags beside it are the bounds every
  resource agrees on, which are all a validator applies when it is given no `resourceType`.

Everything the generator does not understand stops the run with a message naming the type and member.
It never guesses.
