// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

'use strict';
// The render_formula worker: prepares the TeX the way the widget page does and renders it with the pinned KaTeX, in a
// worker thread the server terminates at its wall-clock bound. Plain JavaScript on purpose: one file resolves from
// src/tools under the tests and from dist/tools in the published package (tsc copies it with allowJs), with no build
// order between a compiled worker and its caller. It is not a tool and imports nothing from the tool barrel.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const { parentPort, workerData } = require('node:worker_threads');
const { injectFormulaPattern, theInlineScript } = require('@cfq/widgets');

/**
 * The widget page's own prepareLatex, taken from the page's inline script. The script runs in a context that holds only
 * a document whose listener registration does nothing: the page's top-level code reaches no network and no file from there.
 */
function pagePrepare(widgetPage) {
  const sandbox = {
    document: { addEventListener() {} },
    console: { log() {}, warn() {}, error() {} },
  };
  const context = vm.createContext(sandbox);
  const script = theInlineScript(injectFormulaPattern(fs.readFileSync(widgetPage, 'utf8')));
  vm.runInContext(script, context, { filename: 'katex_widget.html inline script' });
  if (typeof sandbox.prepareLatex !== 'function') {
    throw new Error('the widget page defines no prepareLatex');
  }
  return sandbox.prepareLatex;
}

/** The pinned script, hashed before it runs so the bytes that execute are the bytes the manifest pinned. */
function loadPinnedKatex(file, expectedSha256, pinnedVersion) {
  const actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actual !== expectedSha256) {
    const err = new Error(
      `${file} has sha256 ${actual}; the vendor manifest records ${expectedSha256}`,
    );
    err.name = 'KatexDigestError';
    throw err;
  }
  const katex = require(file);
  if (katex.version !== pinnedVersion) {
    const err = new Error(
      `the vendored KaTeX is version ${katex.version}; the widget package pins ${pinnedVersion}`,
    );
    err.name = 'KatexVersionError';
    throw err;
  }
  return katex;
}

function run(data, katex, prepareLatex) {
  const prepared = prepareLatex(data.tex, data.background);
  let html;
  try {
    html = katex.renderToString(prepared, {
      displayMode: data.displayMode,
      throwOnError: true,
      trust: false,
      strict: 'error',
      macros: {},
      maxExpand: data.maxExpand,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'ParseError') {
      return { kind: 'parseError', prepared, message: err.message };
    }
    throw err;
  }
  const bytes = Buffer.byteLength(html, 'utf8');
  // The size is measured here so an oversize page never crosses the thread boundary.
  if (bytes > data.maxHtmlBytes) return { kind: 'tooLarge', bytes };
  return { kind: 'html', html, prepared, bytes };
}

function failure(err) {
  return {
    kind: 'error',
    name: err instanceof Error && err.name ? err.name : 'Error',
    message: err instanceof Error ? err.message : String(err),
  };
}

let message;
try {
  // Setup does not depend on the TeX: it loads and checks the pinned script and compiles the widget page's own code.
  // The server starts its render clock when it reads "ready", so how long a loaded machine takes to get here never
  // counts against the bound on the TeX-dependent work below.
  const katex = loadPinnedKatex(
    workerData.katexFile,
    workerData.expectedSha256,
    workerData.pinnedVersion,
  );
  const prepareLatex = pagePrepare(workerData.widgetPage);
  parentPort.postMessage({ kind: 'ready' });
  message = run(workerData, katex, prepareLatex);
} catch (err) {
  message = failure(err);
}
parentPort.postMessage(message);
