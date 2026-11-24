// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import {
  LINEAGE_PAGE,
  cspHash,
  cspMeta,
  inlineScripts,
  inlineStyles,
  parsePolicy,
  sha256Hex,
} from '../src';

/**
 * The sha256 of this package's copy of the dataset lineage page, recorded when the copy was taken
 * from the upstream page. The test pins the local asset: it catches an edit to the copy that does
 * not also move this constant. It reads nothing from upstream, so a change upstream is not seen.
 */
const LOCAL_LINEAGE_PAGE_SHA256 =
  '593308882effea85a5b3d7c3f6f7e56580b02940646262d5992673bbb3040903';

const page = () => fs.readFileSync(LINEAGE_PAGE);

describe('the dataset lineage page is the pinned local copy', () => {
  test('its sha256 equals the recorded digest of the local asset', () => {
    expect(sha256Hex(page())).toBe(LOCAL_LINEAGE_PAGE_SHA256);
  });

  test('the digests in its policy are the hashes of its inline script and its inline style', () => {
    const html = page().toString('utf8');
    const directives = parsePolicy(cspMeta(html)!);
    const scripts = inlineScripts(html);
    const styles = inlineStyles(html);
    expect(scripts).toHaveLength(1);
    expect(styles).toHaveLength(1);
    expect(directives['script-src']).toContain(cspHash(scripts[0]));
    expect(directives['style-src']).toEqual([cspHash(styles[0])]);
  });
});
