// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Copies the pinned browser libraries from node_modules into assets/vendor/, laid out exactly as
 * the two pages reference them, and writes assets/vendor-manifest.json with each file's sha256.
 *
 * Refuses, writing nothing, when an installed library is not at its pinned version: the pages are
 * byte-identical copies whose behavior was measured against these versions, and a KaTeX or D3
 * major upgrade is a deliberate change gated by the harness.
 *
 * Run: yarn workspace @cfq/widgets vendor (also runs as pretest and prepack).
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';

const PKG_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(PKG_DIR, 'assets');
const VENDOR_DIR = path.join(ASSETS_DIR, 'vendor');
const MANIFEST = path.join(ASSETS_DIR, 'vendor-manifest.json');
const THIRD_PARTY = path.join(PKG_DIR, 'THIRD-PARTY-LICENSES');

export interface VendorFile {
  readonly pkg: 'katex' | 'd3' | 'pako';
  /** Path inside the installed package. */
  readonly from: string;
  /** Path under assets/vendor/, which is also the path the page references. */
  readonly to: string;
}

export const VENDOR_FILES: ReadonlyArray<VendorFile> = [
  { pkg: 'katex', from: 'dist/katex.min.js', to: 'katex/katex.min.js' },
  { pkg: 'katex', from: 'dist/katex.min.css', to: 'katex/katex.min.css' },
  { pkg: 'd3', from: 'dist/d3.min.js', to: 'd3.min.js' },
  // The lineage viewer loads pako from katex/pako.min.js. Its markup is a byte copy pinned by its
  // CSP hash, so the library goes where the page looks.
  { pkg: 'pako', from: 'dist/pako.min.js', to: 'katex/pako.min.js' },
];

/** katex.min.css references its fonts at fonts/ beside itself. */
export const VENDOR_FONT_DIR = { pkg: 'katex', from: 'dist/fonts', to: 'katex/fonts' } as const;

/** The library a path under assets/vendor/ comes from. */
export function libraryOf(rel: string): 'katex' | 'd3' | 'pako' {
  if (rel === 'katex/pako.min.js') return 'pako';
  if (rel === 'd3.min.js') return 'd3';
  if (rel.startsWith('katex/')) return 'katex';
  throw new Error(`no library is known for ${rel}`);
}

export interface VendorManifest {
  readonly versions: Record<string, string>;
  readonly files: Record<string, string>;
}

export function satisfiesD3(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major === 7 && minor >= 9;
}

const PINS: Record<string, { describe: string; ok: (v: string) => boolean }> = {
  katex: { describe: 'the pinned 0.16.33', ok: (v) => v === '0.16.33' },
  pako: { describe: 'the pinned 2.1.0', ok: (v) => v === '2.1.0' },
  d3: { describe: '^7.9.0', ok: satisfiesD3 },
};

export function checkPin(pkg: string, version: string): void {
  const pin = PINS[pkg];
  if (!pin) throw new Error(`no pin for ${pkg}`);
  if (!pin.ok(version)) {
    const verb = pkg === 'd3' ? 'is outside' : 'is not';
    throw new Error(
      `${pkg} ${version} ${verb} ${pin.describe}; the pages were measured against the pinned versions, so install the pin before vendoring`,
    );
  }
}

/**
 * The directory of an installed package, found by walking the resolution paths of `req` for
 * `<dir>/<pkg>/package.json`. A package's `exports` map can hide its package.json and its dist
 * files from `require.resolve`, so the lookup never goes through it.
 */
export function packageRoot(req: NodeJS.Require, pkg: string): string {
  for (const dir of req.resolve.paths(pkg) ?? []) {
    const root = path.join(dir, pkg);
    if (fs.existsSync(path.join(root, 'package.json'))) return root;
  }
  throw new Error(`cannot find ${pkg} in any node_modules of ${PKG_DIR}`);
}

/** The zlib license text. pako declares it but ships no file for it, so it is kept here. */
export const ZLIB_LICENSE = `Copyright (C) 1995-2013 Jean-loup Gailly and Mark Adler

This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.`;

const ZLIB_LEAD =
  'The package also declares the Zlib license because it is a port of the zlib library. The zlib\nlicense text:';

const THIRD_PARTY_HEADER = `Third-party licenses for @cfq/widgets

The published tarball carries copies of three libraries under assets/vendor/. Each section below
names the library, its version, its license identifier, every vendored file that comes from it
(paths relative to assets/vendor/), and the license text as the library ships it. The file list
matches assets/vendor-manifest.json.
`;

const SECTION_RULE = '='.repeat(80);

export interface LicenseSection {
  readonly pkg: 'katex' | 'd3' | 'pako';
  /** The version of the installed package. */
  readonly version: string;
  /** The `license` field of the installed package.json. */
  readonly license: string;
  /** Paths under assets/vendor/. */
  readonly files: ReadonlyArray<string>;
  /** The installed LICENSE file. */
  readonly licenseText: string;
}

/**
 * The text of THIRD-PARTY-LICENSES. Each section holds the installed package's LICENSE file as it
 * is on disk (trailing newlines trimmed) and the installed version, so nothing in it is typed by
 * hand except the zlib text that pako does not ship.
 */
export function renderThirdPartyLicenses(sections: ReadonlyArray<LicenseSection>): string {
  const parts: string[] = [THIRD_PARTY_HEADER];
  for (const section of sections) {
    const licenseLine =
      section.pkg === 'pako'
        ? `${section.license}, as declared in the package's package.json`
        : section.license;
    const body =
      section.pkg === 'pako'
        ? `${section.licenseText.trimEnd()}\n\n${ZLIB_LEAD}\n\n${ZLIB_LICENSE}`
        : section.licenseText.trimEnd();
    parts.push(
      [
        SECTION_RULE,
        `${section.pkg} ${section.version}`,
        `License: ${licenseLine}`,
        'Files:',
        ...section.files.map((file) => `  ${file}`),
        '',
        body,
        '',
      ].join('\n'),
    );
  }
  return parts.join('\n');
}

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function vendor(): VendorManifest {
  const req = createRequire(path.join(PKG_DIR, 'package.json'));
  const roots: Record<string, string> = {};
  const versions: Record<string, string> = {};
  for (const pkg of ['katex', 'd3', 'pako']) {
    roots[pkg] = packageRoot(req, pkg);
    const pkgJson = path.join(roots[pkg], 'package.json');
    versions[pkg] = (JSON.parse(fs.readFileSync(pkgJson, 'utf8')) as { version: string }).version;
    checkPin(pkg, versions[pkg]);
  }
  for (const file of VENDOR_FILES) {
    if (!fs.existsSync(path.join(roots[file.pkg], file.from))) {
      throw new Error(
        `${file.pkg} ${versions[file.pkg]} lacks ${file.from}; its dist layout changed, so re-verify VENDOR_FILES before vendoring`,
      );
    }
  }
  const fontSource = path.join(roots[VENDOR_FONT_DIR.pkg], VENDOR_FONT_DIR.from);
  if (!fs.statSync(fontSource, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`katex ${versions.katex} lacks ${VENDOR_FONT_DIR.from}`);
  }

  fs.rmSync(VENDOR_DIR, { recursive: true, force: true });
  const files: Record<string, string> = {};
  for (const file of VENDOR_FILES) {
    const dest = path.join(VENDOR_DIR, file.to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(roots[file.pkg], file.from), dest);
    files[file.to] = sha256(dest);
  }
  for (const name of fs.readdirSync(fontSource).sort()) {
    const dest = path.join(VENDOR_DIR, VENDOR_FONT_DIR.to, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(fontSource, name), dest);
    files[`${VENDOR_FONT_DIR.to}/${name}`] = sha256(dest);
  }
  const manifest: VendorManifest = {
    versions: Object.fromEntries(Object.entries(versions).sort()),
    files: Object.fromEntries(Object.entries(files).sort()),
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');

  const sections: LicenseSection[] = (['d3', 'katex', 'pako'] as const).map((pkg) => {
    const licenseFile = path.join(roots[pkg], 'LICENSE');
    if (!fs.existsSync(licenseFile)) {
      throw new Error(
        `${pkg} ${versions[pkg]} ships no LICENSE file; its license text cannot be copied`,
      );
    }
    const pkgJson = JSON.parse(fs.readFileSync(path.join(roots[pkg], 'package.json'), 'utf8')) as {
      license?: string;
    };
    return {
      pkg,
      version: versions[pkg],
      license: pkgJson.license ?? 'unknown',
      files: Object.keys(manifest.files).filter((rel) => libraryOf(rel) === pkg),
      licenseText: fs.readFileSync(licenseFile, 'utf8'),
    };
  });
  fs.writeFileSync(THIRD_PARTY, renderThirdPartyLicenses(sections));
  return manifest;
}

if (require.main === module) {
  try {
    const manifest = vendor();
    const count = Object.keys(manifest.files).length;
    process.stdout.write(`vendored ${count} files: ${JSON.stringify(manifest.versions)}\n`);
  } catch (error) {
    process.stderr.write(`vendor-assets: ${(error as Error).message}\n`);
    process.exit(1);
  }
}
