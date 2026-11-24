// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The file listing the development tips that name no commit on a squashed delivery branch. */
export const TIP_ALLOWLIST_PATH = join(__dirname, '..', 'validated-runs.allowlist.txt');

/**
 * Parses the tip allowlist: one `<40-hex tip> <what the tip is>` line each. A token that is not 40
 * lowercase hex characters throws, so a typo or an abbreviation cannot sit in the file unnoticed. A line
 * without a description is kept with an empty description for the caller to report.
 */
export function parseTipAllowlist(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const [token, ...description] = line.trim().split(/\s+/);
    if (!/^[0-9a-f]{40}$/.test(token)) {
      throw new Error(`allowlist token ${token} is not 40 lowercase hex characters`);
    }
    entries.set(token, description.join(' '));
  }
  return entries;
}

/** The tip allowlist file as parsed entries; a missing file is an empty list. */
export function readTipAllowlist(): Map<string, string> {
  return parseTipAllowlist(
    existsSync(TIP_ALLOWLIST_PATH) ? readFileSync(TIP_ALLOWLIST_PATH, 'utf8') : '',
  );
}
