# @cfq/widgets

Two static pages that run inside a QuickSight custom-content visual, the emitters that write what
they read, and the harness that proves the two agree.

This page is for people who embed the widgets. To change the widgets, run their tests or work on the
CI job, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Example

`stage(outDir)` writes both pages, content-hashed, with their vendored libraries and an empty
`formulas/` directory. It reads the files that the vendor step writes (see "Vendored libraries"
below), so run that step first. It returns the two file names:

```typescript
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { stage } from '@cfq/widgets';

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-widgets-stage-'));
const staged = stage(out);
// staged is { widget: 'katex-<12hex>.html', lineage: 'lineage-<12hex>.html' }, both under out/static/
```

`lineagePayload` turns a formula payload body into the payload that the lineage viewer reads.
`graph` is the body that `@cfq/core`'s `FormulaPayload.toBody()` returns, `'sales'` is a dashboard
id in it, and the map retitles the lanes of the datasets it names:

```typescript
import { lineagePayload } from '@cfq/widgets';

const payload = lineagePayload(graph, 'sales', { orders: 'Orders', returns: 'Returns' }).toJSON();
// payload has exactly three keys, d, dashboards and topics
```

Both snippets come from this package's tests: `tests/staging.test.ts` for `stage` and
`tests/lineage.test.ts` for `lineagePayload`.

## What is here

- `assets/katex_widget.html`: renders a formula file in one of three modes, chosen by the file's
  keys: `dashboards` (pipeline: a D3 swimlane with a data dictionary), `groups` (tree: a collapsible
  data dictionary), otherwise a table. It fetches only `../formulas/<slug>-<12hex>.json`; any other
  `table` value shows a fixed refusal and fetches nothing. The file-name regex is `@cfq/core`'s
  `FormulaFile.PATTERN`: the asset holds the marker `__CFQ_FORMULA_PATTERN__` (a bare token, outside
  any string) and `stage()` injects the pattern, so the committed asset is not runnable as is.
  The page carries a Content-Security-Policy meta tag. It allows nothing by default: scripts and
  styles load only from the page's own files or by the hash of its one inline script and one inline
  style, fonts and requests go only to the page's own origin, and the policy sets no base element and
  no form target. `stage()` recomputes the inline-script hash after it injects the pattern, so each
  staged page's policy matches its own script. The five styling values the page reads from its URL
  (`bg`, `fg`, `accent`, `accent_fg` and `size`) become CSS custom properties only when they match a
  grammar, and a value that does not is ignored. Every value is at most 64 characters. The four
  colors are a hex color of 3 to 8 digits, a color name of 3 to 24 letters, or an `rgb`, `rgba`,
  `hsl` or `hsla` function whose arguments are up to 40 characters of digits, dots, percent signs,
  spaces, commas, slashes and minus signs. `size` is a number of up to three digits with an optional
  fraction of up to three digits, followed by `px`, `em`, `rem`, `pt` or `%`. KaTeX renders with
  `trust: false`, so a command such as `\href` shows as text in the error color and never becomes a
  link.
- `assets/lineage_viewer.html`: draws the dataset lineage carried in its URL fragment
  (`#v=1&l=<zlib, base64url>`), under a strict Content-Security-Policy that pins its own inline
  script and style by hash. It makes no request but for itself, `d3.min.js` and `katex/pako.min.js`.
  It draws at most 256 lanes, 64 steps per lane, 4,096 steps, 64 dashboards and 256 topics, and
  refuses an inflated payload over 256 KiB.
- `FormulaJson`: file names through `@cfq/core`'s `FormulaFile` (`FormulaJson.slug`, `serialize`
  and `fileName` are thin re-exports of `FormulaFile.slug`, `serialize` and `fileName`:
  `<slug>-<sha256[:12]>.json`, the hash over the bytes written; `FORMULA_FILE_RE` is
  `new RegExp(FormulaFile.PATTERN)`), the table, tree and pipeline payloads, and the `?table=`
  ContentUrl. The pipeline payload is the shape `@cfq/core`'s `FormulaPayload.toBody()` writes
  (`FormulaPayloadBody`); its step `layer` is `source`, `dataprep` or `spice` on the wire.
- `SwimlanePayload`: the fragment encoder and the 2048-character ContentUrl guard
  (`ContentUrlTooLongError { length, max }`; `budget()` returns `{ used, remaining, tight, message }`).
  A synth-time token base needs `assumedViewerUrlLength`; the text around a CDK token is checked as a
  literal URL (https, no whitespace, a path after the host). The consumer that holds both packages (the
  CDK adapter, or an application importing both) calls `lineagePayload()`, `url()` and `budget()` and
  surfaces `tight`; `@cfq/core` never does, because it cannot import this package.
- `lineagePayload(graph, dashboardId, datasetNames?)`: projects a `FormulaPayloadBody` (the
  `graph` parameter is typed `LineageGraph`, an alias of core's type, whose `d`
  member is the lineage graph proper) onto a `SwimlanePayload`; the map's keys choose the lanes and
  its values retitle them. `FormulaJson.fromSheet` and `FormulaJson.pipeline` read the same body.
- `stage(outDir)`: lays out `static/` (both pages, content-hashed, the widget with
  `FormulaFile.PATTERN` injected at its marker through a replacer function, plus the vendored
  libraries at the paths the pages reference) and an empty `formulas/`, the shape the CDK adapter
  uploads.

## Vendored libraries

`yarn workspace @cfq/widgets vendor` (also `pretest` and `prepack`) copies `katex 0.16.33`,
`d3 ^7.9.0` and `pako 2.1.0` from `node_modules` into `assets/vendor/` and writes
`assets/vendor-manifest.json` with each file's sha256 and the installed versions. It checks the version
that is installed (the lockfile's, not the range in `package.json`) before it copies anything and refuses
one outside what the pages were measured against: `katex` must be exactly `0.16.33` and `pako` exactly
`2.1.0`, while `d3` is an accepted range, any `7.x` from `7.9` up. `scripts/vendor-assets.ts` holds the
three checks (`PINS`). `pako` is
placed at `katex/pako.min.js` because that is where the viewer's byte-identical markup loads it.
The viewer page is a byte copy of its source. The widget page is a byte copy plus two edits: the
formula-file regex literal replaced by the `__CFQ_FORMULA_PATTERN__` marker (its gate reads the
remainder after `../formulas/`), and one added line in `renderPipeline` that reads the `source` layer
name as the page's `redshift` key; its diff against the source is those edits. Each page's content
hash is its staged file name (the widget's over the injected bytes), so an edit is a new file, and
for the viewer a new CSP hash check.

## Limits

- The widget labels the source-table lane "Redshift" and the DataPrep lane "DataPrep V3"; these are
  the page's own strings, so a graph whose sources are elsewhere still shows those labels. The
  layer key `source` (the graph's and `@cfq/core`'s spelling) is read by the widget through its one
  added line and written for the viewer as `redshift` by `lineagePayload`; the old spelling is
  still read everywhere.
- The harness models no layout, no real network and no `style` members; the browser arm covers
  counts, texts, requests, errors and policy violations, not positions or colors.
- The `FormulaPayloadBody` every emitter reads is built by `@cfq/core`'s `FormulaPayload.toBody()`;
  this package derives nothing from dataset definitions. Column kinds for the tree are read from the
  body's dictionary encoding (`t: "Calc"`, a `(joined) ` description prefix), and the tree's `cron`
  exists only when the body's cadence carries a schedule expression.
