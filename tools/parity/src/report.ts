// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CanonicalOptions, canonicalizeDefinition } from './canonical';
import { Difference, allDifferences } from './diff';

export type FileStatus = 'match' | 'differs' | 'missing-in-port' | 'missing-in-oracle';
export interface FileReport {
  readonly name: string;
  readonly status: FileStatus;
  readonly differences: Difference[];
}
export interface ParityReport {
  readonly version: 1;
  readonly generatedAt: string;
  readonly oracleDir: string;
  readonly portDir: string;
  readonly ignore: string[];
  readonly files: FileReport[];
  readonly summary: {
    files: number;
    matching: number;
    differing: number;
    missing: number;
    pointers: number;
  };
}

const jsonFiles = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  const nested = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  if (nested.length > 0) {
    throw new Error(
      `${dir} holds subdirectories (${nested.sort().join(', ')}); the comparator reads one flat directory of .json files`,
    );
  }
  return entries
    .map((e) => e.name)
    .filter((f) => f.endsWith('.json'))
    .sort();
};

export function compareDirs(
  oracleDir: string,
  portDir: string,
  options: CanonicalOptions = {},
): ParityReport {
  const names = [...new Set([...jsonFiles(oracleDir), ...jsonFiles(portDir)])].sort();
  if (names.length === 0) throw new Error(`no .json files in ${oracleDir} or ${portDir}`);
  const files: FileReport[] = names.map((name) => {
    const o = join(oracleDir, name);
    const p = join(portDir, name);
    if (!existsSync(o)) return { name, status: 'missing-in-oracle', differences: [] };
    if (!existsSync(p)) return { name, status: 'missing-in-port', differences: [] };
    const differences = allDifferences(
      canonicalizeDefinition(JSON.parse(readFileSync(o, 'utf8')), options),
      canonicalizeDefinition(JSON.parse(readFileSync(p, 'utf8')), options),
    );
    return { name, status: differences.length === 0 ? 'match' : 'differs', differences };
  });
  const count = (s: FileStatus): number => files.filter((f) => f.status === s).length;
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    oracleDir,
    portDir,
    ignore: options.ignore ?? [],
    files,
    summary: {
      files: files.length,
      matching: count('match'),
      differing: count('differs'),
      missing: count('missing-in-port') + count('missing-in-oracle'),
      pointers: files.reduce((n, f) => n + f.differences.length, 0),
    },
  };
}
