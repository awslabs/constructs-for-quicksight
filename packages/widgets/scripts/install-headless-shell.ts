// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Install chrome-headless-shell at the build id the installed puppeteer-core declares, into
 * PUPPETEER_CACHE_DIR (or puppeteer's default cache), through @puppeteer/browsers, which is
 * puppeteer-core's own dependency. A developer runs it once; the CI job does not (it connects to
 * its Chrome service container). Idempotent: an installed build is left as it is.
 */
import { createRequire } from 'node:module';
import * as path from 'node:path';
import {
  cachedHeadlessShell,
  declaredHeadlessShellBuild,
  puppeteerCacheDir,
} from '../tests/browser';

async function main(): Promise<void> {
  const already = cachedHeadlessShell();
  if (already.path) {
    process.stdout.write(`chrome-headless-shell already installed at ${already.path}\n`);
    return;
  }
  const { build, why } = declaredHeadlessShellBuild();
  if (!build) throw new Error(why);
  const browsers = createRequire(path.resolve(__dirname, '..', 'package.json'))(
    '@puppeteer/browsers',
  );
  const installed = await browsers.install({
    browser: 'chrome-headless-shell',
    buildId: build,
    cacheDir: puppeteerCacheDir(),
  });
  process.stdout.write(`installed chrome-headless-shell ${build} at ${installed.executablePath}\n`);
}

main().catch((error) => {
  process.stderr.write(`install-headless-shell: ${(error as Error).message}\n`);
  process.exit(1);
});
