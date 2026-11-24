// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { VENDOR_DIR, sha256Hex } from '../src';
import {
  VENDOR_FILES,
  VENDOR_FONT_DIR,
  VendorManifest,
  checkPin,
  libraryOf,
  packageRoot,
  renderThirdPartyLicenses,
  satisfiesD3,
} from '../scripts/vendor-assets';

const PACKAGE_DIR = path.resolve(VENDOR_DIR, '..', '..');
const PACKAGE_JSON = path.join(PACKAGE_DIR, 'package.json');
const MANIFEST = path.join(VENDOR_DIR, '..', 'vendor-manifest.json');

function walk(dir: string, prefix = ''): string[] {
  const names: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      names.push(...walk(path.join(dir, entry.name), `${prefix}${entry.name}/`));
    } else {
      names.push(`${prefix}${entry.name}`);
    }
  }
  return names;
}

describe('the version pins', () => {
  test('katex and pako are exact, d3 is caret 7.9.0', () => {
    expect(() => checkPin('katex', '0.16.33')).not.toThrow();
    expect(() => checkPin('katex', '0.16.34')).toThrow(
      /katex 0\.16\.34 is not the pinned 0\.16\.33/,
    );
    expect(() => checkPin('pako', '2.1.0')).not.toThrow();
    expect(() => checkPin('pako', '2.0.4')).toThrow(/pako 2\.0\.4 is not the pinned 2\.1\.0/);
    expect(() => checkPin('d3', '7.9.0')).not.toThrow();
    expect(() => checkPin('d3', '7.12.3')).not.toThrow();
    expect(() => checkPin('d3', '7.8.5')).toThrow(/d3 7\.8\.5 is outside \^7\.9\.0/);
    expect(() => checkPin('d3', '8.0.0')).toThrow(/outside \^7\.9\.0/);
    expect(() => checkPin('unknown', '1.0.0')).toThrow(/no pin for unknown/);
  });

  test('satisfiesD3 reads major, minor and patch as numbers', () => {
    expect(satisfiesD3('7.9.0')).toBe(true);
    expect(satisfiesD3('7.10.0')).toBe(true);
    expect(satisfiesD3('7.9')).toBe(false);
    expect(satisfiesD3('v7.9.0')).toBe(false);
  });
});

describe('the vendored tree (written by pretest)', () => {
  const manifest = () => JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as VendorManifest;

  test('the manifest pins the three libraries', () => {
    const { versions } = manifest();
    expect(versions.katex).toBe('0.16.33');
    expect(versions.pako).toBe('2.1.0');
    expect(satisfiesD3(versions.d3)).toBe(true);
  });

  test('every file on disk is in the manifest with its sha256, and nothing else is on disk', () => {
    const { files } = manifest();
    const onDisk = walk(VENDOR_DIR).sort();
    expect(onDisk).toEqual(Object.keys(files).sort());
    for (const rel of onDisk) {
      expect(sha256Hex(fs.readFileSync(path.join(VENDOR_DIR, rel)))).toBe(files[rel]);
    }
  });

  test("the layout is the pages' relative references", () => {
    const { files } = manifest();
    for (const file of VENDOR_FILES) expect(files).toHaveProperty([file.to]);
    const fonts = Object.keys(files).filter((rel) => rel.startsWith(`${VENDOR_FONT_DIR.to}/`));
    expect(fonts.some((rel) => rel.endsWith('.woff2'))).toBe(true);
    expect(files).toHaveProperty(['katex/pako.min.js']);
    expect(files).toHaveProperty(['d3.min.js']);
  });

  test('THIRD-PARTY-LICENSES is the text the vendor script writes from the installed packages', () => {
    const req = createRequire(PACKAGE_JSON);
    const { versions, files } = manifest();
    const sections = (['d3', 'katex', 'pako'] as const).map((pkg) => {
      const root = packageRoot(req, pkg);
      const installed = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
        version: string;
        license: string;
      };
      expect(installed.version).toBe(versions[pkg]);
      return {
        pkg,
        version: installed.version,
        license: installed.license,
        files: Object.keys(files).filter((rel) => libraryOf(rel) === pkg),
        licenseText: fs.readFileSync(path.join(root, 'LICENSE'), 'utf8'),
      };
    });
    expect(fs.readFileSync(path.join(PACKAGE_DIR, 'THIRD-PARTY-LICENSES'), 'utf8')).toBe(
      renderThirdPartyLicenses(sections),
    );
  });

  test('THIRD-PARTY-LICENSES names every file under assets/vendor as a whole trimmed line', () => {
    // The same rule scripts/release-check.sh applies: a line, trimmed, is the path or ends in /<path>.
    const notice = fs.readFileSync(path.join(PACKAGE_DIR, 'THIRD-PARTY-LICENSES'), 'utf8');
    const lines = notice.split('\n').map((line) => line.trim());
    const named = (rel: string) => lines.some((line) => line === rel || line.endsWith(`/${rel}`));
    expect(walk(VENDOR_DIR).filter((rel) => !named(rel))).toEqual([]);
  });

  test("the vendored javascript is the package's own dist file", () => {
    const d3Root = packageRoot(createRequire(PACKAGE_JSON), 'd3');
    expect(fs.readFileSync(path.join(VENDOR_DIR, 'd3.min.js'))).toEqual(
      fs.readFileSync(path.join(d3Root, 'dist', 'd3.min.js')),
    );
  });

  test('a package that is installed nowhere on the resolution path is refused', () => {
    expect(() => packageRoot(createRequire(PACKAGE_JSON), 'no-such-package-zq')).toThrow(
      /cannot find no-such-package-zq/,
    );
  });
});
