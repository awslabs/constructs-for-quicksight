# Parity tool

`cfq-parity` compares two directories of QuickSight definition JSON files, a reference directory
and the directory this library produces, and writes `parity-report.json` listing every JSON pointer
at which they differ. It is a maintainers' tool for checking that definitions built with this
library match definitions from another generator. It does not run in CI, and the committed tests
use synthetic definitions under `tests/fixtures/`.

Do not commit the files it reads or writes. Reference definitions can carry table and column names
that the scrub denylist forbids in this repository. Keep the reference files, the library output and
the report in a directory outside the repository: the scrub check scans tracked files only, so an
untracked reference directory inside the tree is one `git add -A` from a leak.

## 1. The reference directory

The reference is one JSON file per resource, named `<app>--dashboard--<name>.json` for a dashboard
definition and `<app>--dataset--<name>.json` for a dataset's properties. Produce them from your
reference generator by synthesizing it and reading each dashboard's `Definition` and each dataset's
`Properties` from the CloudFormation templates.

The keys are CloudFormation PascalCase (`KPIVisual`, `DataSetIdentifierDeclarations`). Values that
the CDK resolved from tokens are intrinsics (`{"Fn::GetAtt": [...]}`, `{"Ref": "AWS::AccountId"}`).
The comparator does not normalize intrinsics: it compares an intrinsic object member by member, so
`Fn::Join` against `Fn::Sub`, or an intrinsic against a literal, is reported as a difference. It
masks only the partition, region and account of QuickSight ARN strings. Where one side resolves a
token to a literal ARN, ignore that pointer with `--ignore`. The report lists every structural
difference between the two outputs after key sorting; it does not prove the generators equivalent.

If your generator can render a visual with and without the `KPI` casing fixups (`KPIVisual` against
`KpiVisual`), use the output with the fixups for the reference files.

## 2. The library directory

Write a TypeScript entry program outside this repository. It imports `@cfq/core` from this checkout
and exports `dashboards()` and, if datasets are compared, `datasets()`, each returning
`Record<name, definition>` where `name` is the reference file's stem (`<app>--dashboard--<name>`).
Then, from this repository's root:

    yarn build
    yarn workspace @cfq/parity run cfq-parity run --entry /path/to/parity/entry.ts --out /path/to/parity/library

## 3. Compare

    yarn workspace @cfq/parity run cfq-parity compare \
      --oracle /path/to/parity/reference \
      --port /path/to/parity/library \
      --out /path/to/parity/parity-report.json \
      --ignore '/DataSetIdentifierDeclarations/*/DataSetArn'

The reference directory goes to `--oracle` and the library directory to `--port`. Exit 0 means every
paired file matches and no file is unpaired; 1 means at least one difference or unpaired file; 2
means the tool could not run. `--ignore` takes a JSON pointer with `*` matching one segment and may
repeat. Use it only for members whose difference is by design (for example ARNs that the reference
resolves at deploy time), and list every ignore wherever you report the result.

## Differences by design

These show up in the report and are not defects of the library:

- **Sheet ids** are sha256-derived.
- **Visual ids** are derived: the first 12 hex digits of `sha256(sheetId + '/' + stableKey + '/' +
ordinal)`, from the static `QsVisual.deriveIdForKey(sheetId, stableKey, ordinal)`. `stableKey` is
  the getter `QsVisual.stableKey`: the visual's chart kind, its dataset identifier (the
  `DataSetDeclaration.identifier`, never a `resourceId`) and its field names, joined with the ASCII
  unit separator (code point 31) between the parts and the ASCII record separator (code point 30)
  between the field names. It is `''` for a section header, page title or bare custom content, and
  for a formula table it is the required `formulaName` prop, the name passed to
  `FormulaFile.fileName`, never the content-hashed file name, so a formula edit moves no visual.
  `deriveId(sheetId, kind, datasetId, fieldNames, ordinal)` builds that key and delegates to
  `deriveIdForKey`. The ordinal is the visual's 0-based index among the same-key siblings already
  placed on that sheet. `QsSheet` and `SheetBuilder` count it per sheet, never process-wide, and pass
  it through `placeOn(sheetId, ordinal?)`; a one-argument `placeOn` is ordinal 0. A reference that
  counts siblings per process gives different ids, so every `VisualId` differs unless the entry
  program passes the reference's ids as the explicit `visualId` each visual's props struct accepts.
  Do that, so the report is not drowned in id lines.
- **Adding a visual** renumbers only the later siblings that share its key, so a change to one sheet
  moves at most those ids.
- **Visuals placed by hand** instead of through a sheet need the entry program to pass the ordinal
  itself. `placeOn` throws nothing about duplicates, so two same-key visuals both placed with the
  one-argument call derive one id. The sheet that takes the second refuses it with
  `VisualPlacementError`, because its recorded ordinal does not equal the sheet's count of that key.
  A repeat that reaches synth is `CFQ-LAYOUT-004`'s, and `DuplicateVisualIdError` is the sheet's
  refusal of an explicit `visualId` already placed on it.
- **The overview heading** is a prop.
- **The formula payload's step `layer`** is renamed to `source | dataprep | spice`.
- **A `DataSetArn` left as a deploy-time token** is a literal ARN or an unresolved
  `${cfq:dataset:<identifier>}` placeholder on the library side. The identifier is the
  `DataSetDeclaration.identifier` the entry program declares, and the ARN or `DataSet` it binds to is
  a value of the manifest's `datasets` map, not part of the definition. Give every declaration the
  reference's `DataSetIdentifier` as its identifier, so field references and calculated fields
  compare equal, and ignore the ARN pointer as above. Pass one `dataSets` entry per in-app dataset a
  definition references, `{ identifier, dataSet }` or `{ identifier, dataSetArn }`, because nothing
  else binds a placeholder. One with no entry stays unbound, which `CFQ-DATASET-004` flags at synth;
  this run never synthesizes, so an unbound placeholder shows in the report as its literal text at the
  ARN pointer. `Dashboard.declarations()` returns what was bound, the `ResolvedDataSetDeclaration[]`
  with every identifier filled, when the entry program wants to read it back.
- **Dataset identifiers** match `^[A-Za-z0-9._-]{1,128}$` and are declared once per resource, else the
  library's dashboard refuses them at construction. A reference `DataSetIdentifier` outside that set
  is a divergence; do not rename the reference file to fix it.
- **`ifelse`** renders flat, so a multi-branch calculated field differs as text.

Everything else the report lists is a candidate defect or a deliberate change, which is
for you to judge.

One rule that this run never reaches, but the same entry program meets the day it is synthesized:
`synth()` refuses two constructs whose assembly file stems (`shortenFileName(fileStem(constructPath))`)
are equal after ASCII lowercasing (`A` to `Z` to `a` to `z`, nothing else; `CaseFoldCollisionError`).
Give sibling constructs ids that differ in more than ASCII letter case: `Sales` beside `sales` is
refused; `Sales` beside `Ventes`, or a dashboard named after its reference file stem, is not.

## Report shape

    {
      "version": 1,
      "generatedAt": "<ISO time>",
      "oracleDir": "...", "portDir": "...", "ignore": ["..."],
      "files": [
        { "name": "<file>.json", "status": "match" | "differs" | "missing-in-port" | "missing-in-oracle",
          "differences": [ { "pointer": "/Sheets/0/Visuals/1/KPIVisual/VisualId", "oracle": ..., "port": ... } ] }
      ],
      "summary": { "files": n, "matching": n, "differing": n, "missing": n, "pointers": n }
    }

In the report, `oracle` is the reference value and `port` is the value this library produced. A
side with no value at the pointer shows `"<missing>"`, which differs from an explicit `null`. An
array element removed by `--ignore` shows as `"<ignored>"` in place, so the positions of the other
elements do not shift. An ignored element that exists on one side only is not reported, as with an
ignored member. Each side's directory must be flat: a subdirectory is refused by name. An
entry program's output names must match `[A-Za-z0-9._-]+`.
Arrays compare by position: a sheet or visual emitted in another order is reported at every pointer
under it, which is the intended reading, because order is part of the definition the service
receives.
