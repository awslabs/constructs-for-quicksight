// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fetchSchemas, main, schemaUrl } from '../src/fetch';
import { QUICKSIGHT_TYPES } from '../src/types';

const DASHBOARD_DOC = JSON.stringify({
  typeName: 'AWS::QuickSight::Dashboard',
  definitions: {},
  properties: {},
  primaryIdentifier: [],
});

function fakeFetch(
  bodies: Record<string, string | number | Uint8Array<ArrayBuffer>>,
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const file = url.slice(url.lastIndexOf('/') + 1);
    const body = bodies[file];
    if (body === undefined) return new Response('missing', { status: 404 });
    if (typeof body === 'number') return new Response('error', { status: body });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

describe('schemaUrl', () => {
  it('builds the per-type registry URL for a region', () => {
    expect(schemaUrl('aws-quicksight-dashboard.json')).toBe(
      'https://schema.cloudformation.us-east-1.amazonaws.com/aws-quicksight-dashboard.json',
    );
    expect(schemaUrl('aws-quicksight-dashboard.json', 'us-west-2')).toBe(
      'https://schema.cloudformation.us-west-2.amazonaws.com/aws-quicksight-dashboard.json',
    );
  });
});

describe('fetchSchemas', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-fetch-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const docFor = (typeName: string) =>
    JSON.stringify({ typeName, definitions: {}, properties: {}, primaryIdentifier: [] });
  const allBodies = Object.fromEntries(QUICKSIGHT_TYPES.map((t) => [t.file, docFor(t.typeName)]));

  it('writes every schema file and a SCHEMA_VERSIONS entry with url, sha256 and date', async () => {
    const versions = await fetchSchemas({
      outDir: dir,
      fetchImpl: fakeFetch(allBodies),
      now: new Date('2026-10-22T18:20:42Z'),
    });
    for (const t of QUICKSIGHT_TYPES) {
      expect(fs.existsSync(path.join(dir, t.file))).toBe(true);
      const entry = versions[t.typeName];
      expect(entry).toBeDefined();
      expect(entry!.source).toBe(schemaUrl(t.file));
      expect(entry!.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(entry!.fetched).toBe('2026-10-22');
    }
  });

  it('writes the file byte-for-byte as served, not re-serialized', async () => {
    const pretty =
      '{\n  "typeName": "AWS::QuickSight::Folder",\n  "definitions": {},\n  "properties": {},\n  "primaryIdentifier": []\n}\n';
    const bodies = { ...allBodies, 'aws-quicksight-folder.json': pretty };
    await fetchSchemas({ outDir: dir, fetchImpl: fakeFetch(bodies), now: new Date() });
    expect(fs.readFileSync(path.join(dir, 'aws-quicksight-folder.json'), 'utf8')).toBe(pretty);
  });

  it('refuses on a non-200 response and writes nothing', async () => {
    const bodies = { ...allBodies, 'aws-quicksight-theme.json': 503 };
    const run = fetchSchemas({ outDir: dir, fetchImpl: fakeFetch(bodies), now: new Date() });
    await expect(run).rejects.toThrow('aws-quicksight-theme.json: HTTP 503');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses a body whose typeName does not match the requested type', async () => {
    const bodies = { ...allBodies, 'aws-quicksight-topic.json': DASHBOARD_DOC };
    const run = fetchSchemas({ outDir: dir, fetchImpl: fakeFetch(bodies), now: new Date() });
    await expect(run).rejects.toThrow(
      'aws-quicksight-topic.json: typeName AWS::QuickSight::Dashboard, expected AWS::QuickSight::Topic',
    );
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses a body that is not JSON', async () => {
    const bodies = { ...allBodies, 'aws-quicksight-folder.json': '<html>throttled</html>' };
    const run = fetchSchemas({ outDir: dir, fetchImpl: fakeFetch(bodies), now: new Date() });
    await expect(run).rejects.toThrow('aws-quicksight-folder.json: body is not JSON');
  });

  it('writes and hashes the wire bytes, a leading UTF-8 BOM included', async () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const wire = Buffer.concat([bom, Buffer.from(docFor('AWS::QuickSight::Folder'))]);
    const bodies = { ...allBodies, 'aws-quicksight-folder.json': Uint8Array.from(wire) };
    const versions = await fetchSchemas({
      outDir: dir,
      fetchImpl: fakeFetch(bodies),
      now: new Date(),
    });
    const written = fs.readFileSync(path.join(dir, 'aws-quicksight-folder.json'));
    expect(written.equals(wire)).toBe(true);
    expect(versions['AWS::QuickSight::Folder']!.sha256).toBe(
      createHash('sha256').update(wire).digest('hex'),
    );
  });

  it('refuses a body that is JSON but not an object, with the file prefix, and writes nothing', async () => {
    const bodies = { ...allBodies, 'aws-quicksight-folder.json': 'null' };
    const run = fetchSchemas({ outDir: dir, fetchImpl: fakeFetch(bodies), now: new Date() });
    await expect(run).rejects.toThrow('aws-quicksight-folder.json: body is not a JSON object');
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('main arguments', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    [['--region']],
    [['--region', '--other']],
    [['--region=eu-west-1']],
    [['--bogus']],
    [['--region', 'eu-west-1', 'extra']],
    [['--region', 'evil.example.com/x']],
  ])('refuses %j with a usage line and reads nothing', async (argv) => {
    const spy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('network must not be reached'));
    await expect(main(argv)).rejects.toThrow('usage: fetch [--region <region>]');
    expect(spy).not.toHaveBeenCalled();
  });

  const versionsFile = path.join(
    __dirname,
    '..',
    '..',
    'core',
    'src',
    'generated',
    'SCHEMA_VERSIONS.json',
  );

  it.each(['us-east-1', 'us-gov-west-1', 'ap-southeast-5', 'eu-isoe-west-1', 'cn-north-1'])(
    'accepts the valid region %s and reaches for that region host first',
    async (region) => {
      const spy = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('network must not be reached'));
      const before = fs.statSync(versionsFile).mtimeMs;
      await expect(main(['--region', region])).rejects.toThrow('network must not be reached');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]![0])).toBe(
        `https://schema.cloudformation.${region}.amazonaws.com/${QUICKSIGHT_TYPES[0]!.file}`,
      );
      expect(fs.statSync(versionsFile).mtimeMs).toBe(before);
    },
  );
});
