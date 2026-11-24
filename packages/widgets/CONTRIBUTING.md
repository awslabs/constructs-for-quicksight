# Contributing to @cfq/widgets

This page covers the test harness and the CI job for the widget pages. For what the pages do and how
to embed them, see [README.md](README.md). For repository-wide setup, commit and pull request rules,
see the [root CONTRIBUTING.md](../../CONTRIBUTING.md).

Before you change a page, run `yarn workspace @cfq/widgets vendor` so `assets/vendor/` holds the
pinned libraries (the README's "Vendored libraries" section explains the pins). An edit to a page
changes its content hash and therefore its staged file name. For the lineage viewer it also changes
the hash its Content-Security-Policy pins, which the tests check.

## Tests and where each arm runs

- `node:vm` harness (`tests/harness.ts`): runs the widget's own inline script, with the pattern
  injected as `stage()` injects it, with a strict fake DOM. Covers the three modes, the allowlist
  (45 refusals), the injected regex's `source`, and every undeclared read. Needs only node; runs
  everywhere.
- Real KaTeX (`tests/katex-real.test.ts`): renders the page's prepared TeX with the installed
  `katex`. Skips when `node_modules/katex` is absent; `CFQ_REQUIRE_KATEX=1` makes that a failure.
- Headless browser (`tests/browser.test.ts`): stages the package, serves it with Node's `http` and
  loads both pages in headless Chrome through `puppeteer-core`, connected to a DevTools endpoint or
  launched. Skips, naming every lookup's reason, when no browser is found; `CFQ_REQUIRE_BROWSER=1`
  makes that a failure.
- The KaTeX gate (`tests/katex-gate.ts`, run by jest's global setup and teardown): a skipped test
  reads as a pass, so each of three arms records itself once its tests have run: `vm-render` (the
  page's script under `node:vm`), `real-katex` and `browser-visit`. At the end of the run the
  teardown prints which arms ran and which flags were set. `CFQ_REQUIRE_KATEX=1` fails the run when
  `vm-render` or `real-katex` did not run, and `CFQ_REQUIRE_BROWSER=1` fails it when `browser-visit`
  did not run. A run that selects a subset of the files fails the same way, so the flag belongs to
  a full run of the package's suite with `node_modules` installed. Without a flag the record is
  printed and the run passes. The record lives in a directory under the system temp directory that
  the teardown removes; nothing is written into the tree. The `test` job sets
  `CFQ_REQUIRE_KATEX=1`; the `widgets-browser` job runs one file and sets only
  `CFQ_REQUIRE_BROWSER=1`.

### Which browser the arm uses

1. `CFQ_BROWSER_URL`, if set: a DevTools endpoint the arm connects to (the CI job's Chrome service
   container, reached at its IP address on port 9222, because Chrome answers a DevTools request
   with an error when the Host header is a name such as the service alias). The arm's server then listens on the container's own address,
   because the browser runs in another container and cannot reach this one's loopback. Every other
   route serves on `127.0.0.1` only.
2. `PUPPETEER_EXECUTABLE_PATH`, if set (a warning when it is not `chrome-headless-shell`).
3. The `chrome-headless-shell` build the installed `puppeteer-core` declares, from puppeteer's cache
   (`PUPPETEER_CACHE_DIR`, else `~/.cache/puppeteer`). Install it with
   `yarn workspace @cfq/widgets install-browser`.
4. `chromium`, `chromium-browser`, `google-chrome` or `google-chrome-stable` on `PATH`, with a
   warning: a branded Chrome reaches its vendor's services on its own while the arm runs, and the
   headless shell makes no request of its own.

### The CI job

The `widgets-browser` job in `.gitlab-ci.yml` runs on the repository's Node 22 image with Chrome as
a service container: `public.ecr.aws/zebrunner/chrome:154.0@sha256:acbf0f8169e4f12f794f2ce3d3999e0faea81069fe874bb22642e1dcdd5d48e5`
(Google Chrome 154 on Ubuntu 22.04, pinned by digest, pulled from the ECR Public Gallery; every CI
image in this repository is) under the alias `chrome`. Chrome 154 under `--headless=new` binds its
DevTools port to loopback (`127.0.0.1:9223`) whatever `--remote-debugging-address` says, so the service
command also starts a small Python relay that listens on `0.0.0.0:9222` and copies bytes to 9223. The
relay first waits until Chrome accepts a connection on 9223 and only then binds 9222, so
`HEALTHCHECK_TCP_PORT: 9222` passes only when Chrome is up and the job starts after that. Do not remove the
relay: without it the port the job reaches is not the one Chrome listens on. Chrome's DevTools HTTP
handler answers 500 to a `Host` header that is neither `localhost` nor an IP address, and the relay does
not rewrite headers, so the job script resolves the alias with `getent ahostsv4 chrome` and sets
`CFQ_BROWSER_URL` to `http://<that address>:9222`, with `CFQ_REQUIRE_BROWSER=1`, so a run that reaches no
browser fails instead of skipping. Nothing is downloaded during the job but the two pinned images
and the repository's locked dependencies (`yarn install --frozen-lockfile`).
