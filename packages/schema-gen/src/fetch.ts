// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { QUICKSIGHT_TYPES, SchemaVersions } from './types';

export function schemaUrl(file: string, region = 'us-east-1'): string {
  return `https://schema.cloudformation.${region}.amazonaws.com/${file}`;
}

export interface FetchOptions {
  /** Directory that receives one <file>.json per type. */
  readonly outDir: string;
  readonly region?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: Date;
}

/**
 * Downloads the registry schema of every type in QUICKSIGHT_TYPES. All of them are fetched and checked before any file is
 * written, so a failure leaves the committed schemas as they were.
 */
export async function fetchSchemas(opts: FetchOptions): Promise<SchemaVersions> {
  const doFetch = opts.fetchImpl ?? fetch;
  const fetched = (opts.now ?? new Date()).toISOString().slice(0, 10);
  const staged: { file: string; body: Buffer; typeName: string; url: string }[] = [];
  for (const t of QUICKSIGHT_TYPES) {
    const url = schemaUrl(t.file, opts.region);
    const res = await doFetch(url);
    if (res.status !== 200) throw new Error(`${t.file}: HTTP ${res.status} from ${url}`);
    // The wire bytes are what get hashed and written; text is decoded from them only to be parsed.
    const body = Buffer.from(await res.arrayBuffer());
    let doc: { typeName?: string } | null;
    try {
      doc = JSON.parse(new TextDecoder().decode(body));
    } catch {
      throw new Error(`${t.file}: body is not JSON`);
    }
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
      throw new Error(`${t.file}: body is not a JSON object`);
    }
    if (doc.typeName !== t.typeName) {
      throw new Error(`${t.file}: typeName ${doc.typeName}, expected ${t.typeName}`);
    }
    staged.push({ file: t.file, body, typeName: t.typeName, url });
  }
  fs.mkdirSync(opts.outDir, { recursive: true });
  const versions: SchemaVersions = {};
  for (const s of staged) {
    // nosemgrep: fs-remove-or-write-non-literal-path -- a file name from the fixed schema list, under the output directory the operator named
    fs.writeFileSync(path.join(opts.outDir, s.file), s.body);
    const sha256 = createHash('sha256').update(s.body).digest('hex');
    versions[s.typeName] = { source: s.url, sha256, fetched };
  }
  return versions;
}

const USAGE = 'usage: fetch [--region <region>]';

/** CLI: node dist/fetch.js [--region us-east-1]. Writes schemas/ and core's SCHEMA_VERSIONS.json. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  // Only no arguments, or exactly one `--region <value>` pair; the value is interpolated into the host name.
  const valid =
    argv.length === 0 ||
    (argv.length === 2 && argv[0] === '--region' && /^[a-z]{2}(-[a-z]+)+-\d+$/.test(argv[1]!));
  if (!valid) throw new Error(USAGE);
  const region = argv.length === 2 ? argv[1] : undefined;
  const here = path.resolve(__dirname, '..');
  const outDir = path.join(here, 'schemas');
  const versionsPath = path.resolve(here, '..', 'core', 'src', 'generated', 'SCHEMA_VERSIONS.json');
  const versions = await fetchSchemas({ outDir, region });
  fs.mkdirSync(path.dirname(versionsPath), { recursive: true });
  const sorted = Object.fromEntries(
    Object.keys(versions)
      .sort()
      .map((k) => [k, versions[k]!]),
  );
  // nosemgrep: fs-remove-or-write-non-literal-path -- the versions file sits in the output directory the operator named
  fs.writeFileSync(versionsPath, JSON.stringify(sorted, null, 2) + '\n');
  for (const [typeName, v] of Object.entries(sorted)) {
    process.stdout.write(`${typeName} ${v.sha256.slice(0, 16)} ${v.fetched}\n`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    process.exit(1);
  });
}
