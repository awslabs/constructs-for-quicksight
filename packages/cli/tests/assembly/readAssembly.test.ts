// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { concurrentSynthText } from '@cfq/core/assembly';
import { readAssembly, readJsonFile } from '../../src/assembly/readAssembly';
import { runPlan } from '../../src/commands/plan';
import { AssemblyReadError, CliExitError } from '../../src/errors';

/** Runs right after core's manifest check returns, when a case sets it; cleared after each case. */
let mockAfterManifestCheck: (() => void) | undefined;

jest.mock('@cfq/core/assembly', () => {
  const actual = jest.requireActual<typeof import('@cfq/core/assembly')>('@cfq/core/assembly');
  return {
    ...actual,
    readAssemblyManifest: (directory: string) => {
      const manifest = actual.readAssemblyManifest(directory);
      mockAfterManifestCheck?.();
      return manifest;
    },
  };
});

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'assembly');

/**
 * The module object the code under test calls into. `import * as fs` compiles to a namespace wrapper whose members are
 * non-configurable getters over this object, so a spy goes on the object itself and every caller (this file's wrapper, the
 * reader's, core's named imports) sees it.
 */
const realFs = jest.requireActual<typeof import('node:fs')>('node:fs');

/** A manifest parsed from disk and edited in place by a case; every key beyond the two the reader requires stays open. */
type MutableManifest = {
  version: unknown;
  resources: Array<{ files: Record<string, unknown>; [key: string]: unknown }>;
} & Record<string, unknown>;

/** Every temporary directory a case made; removed after each case so a run leaves nothing behind. */
const made: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function copyFixture(): string {
  const dir = tempDir('cfq-asm-');
  for (const f of fs.readdirSync(FIXTURE))
    fs.copyFileSync(path.join(FIXTURE, f), path.join(dir, f));
  return dir;
}

/**
 * Writes a `manifest.run.json` that lists the sha256 of the named files in `dir` (every file when `only` is absent), as the
 * synthesizer records them.
 */
function writeRunSidecar(dir: string, only?: readonly string[]): void {
  const files: Record<string, string> = {};
  for (const f of only ?? fs.readdirSync(dir)) {
    files[f] = createHash('sha256')
      .update(fs.readFileSync(path.join(dir, f)))
      .digest('hex');
  }
  fs.writeFileSync(
    path.join(dir, 'manifest.run.json'),
    JSON.stringify({ version: 1, run: 'run-1', files }),
  );
}

afterEach(() => {
  mockAfterManifestCheck = undefined;
  jest.restoreAllMocks();
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
  made.length = 0;
});

const ROOT_SKIP_REASON = 'root reads a chmod-000 file; this row proves nothing as root';

/**
 * Registers a row that needs a caller a mode of 000 refuses. As root the row is registered skipped, with the reason in its
 * title, so a run reports it skipped and never passed; any other caller runs it unchanged.
 */
type RowRegistration = { register: typeof it; title: (t: string) => string };

function nonRootRow(uid: number | undefined): RowRegistration {
  const asRoot = uid === 0;
  return {
    register: asRoot ? it.skip : it,
    title: (t) => (asRoot ? `${t} [skipped: ${ROOT_SKIP_REASON}]` : t),
  };
}

const nonRoot = nonRootRow(process.getuid?.());

/** `it` for a row that needs a non-root caller. */
const itNonRoot = (title: string, fn: () => void): void => {
  nonRoot.register(nonRoot.title(title), fn);
};

function readManifest(dir: string): MutableManifest {
  return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as MutableManifest;
}

function writeManifest(dir: string, manifest: unknown): void {
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
}

function thrownBy(fn: () => unknown): Error | undefined {
  try {
    fn();
  } catch (e) {
    return e as Error;
  }
  return undefined;
}

/** The one text for a manifest that parses but fails the reader's shape rules, with the resolved assembly directory. */
function notRecognized(dir: string): string {
  return `${path.resolve(dir)}${path.sep}manifest.json found but not recognized; remove the directory's cfq files yourself or choose another outdir`;
}

/** The one text for an unfinished assembly, whichever sign says so. */
function unfinished(dir: string): string {
  return `${path.resolve(dir)} holds an unfinished assembly: the previous synth did not finish; run synth again`;
}

describe('readAssembly', () => {
  it('loads the manifest and every resource in manifest order', () => {
    const asm = readAssembly(FIXTURE);
    expect(asm.manifest.version).toBe(1);
    expect(asm.directory).toBe(path.resolve(FIXTURE));
    expect(asm.resources.map((r) => r.entry.constructPath)).toEqual(['app/Orders', 'app/Sales']);
    expect(asm.resources[1].cliInput['DashboardId']).toBe('sales-dash');
    expect(asm.resources[0].template['Resources']).toBeDefined();
    expect(asm.resources[1].permissionsCliInput?.['DashboardId']).toBe('sales-dash');
    expect(asm.resources[0].permissionsCliInput).toBeUndefined();
  });

  it('refuses a directory with no manifest, and a manifest.json that is not a regular file', () => {
    const empty = tempDir('cfq-asm-');
    expect(() => readAssembly(empty)).toThrow(/manifest\.json: not found/);

    const linked = copyFixture();
    fs.renameSync(path.join(linked, 'manifest.json'), path.join(linked, 'real-manifest.json'));
    fs.symlinkSync(path.join(linked, 'real-manifest.json'), path.join(linked, 'manifest.json'));
    expect(() => readAssembly(linked)).toThrow(notRecognized(linked));

    const directory = copyFixture();
    fs.unlinkSync(path.join(directory, 'manifest.json'));
    fs.mkdirSync(path.join(directory, 'manifest.json'));
    expect(() => readAssembly(directory)).toThrow(notRecognized(directory));
  });

  itNonRoot(
    'refuses a manifest.json it cannot read with the errno, never as not valid JSON and never with a remedy that removes files',
    () => {
      // A mode of 000 refuses the owner too, unless the process is root, where this row is skipped.
      expect(process.getuid?.()).not.toBe(0);
      const dir = copyFixture();
      fs.chmodSync(path.join(dir, 'manifest.json'), 0o000);
      const message = thrownBy(() => readAssembly(dir))?.message;
      expect(message).toBe('manifest.json: cannot read (EACCES)');
      expect(message).not.toMatch(/not valid JSON|remove/);
      fs.chmodSync(path.join(dir, 'manifest.json'), 0o600);
      expect(readAssembly(dir).resources).toHaveLength(2);
    },
  );

  it('refuses a manifest of another version', () => {
    const dir = copyFixture();
    const m = readManifest(dir);
    m.version = 2;
    writeManifest(dir, m);
    expect(() => readAssembly(dir)).toThrow(notRecognized(dir));
  });

  it('refuses a manifest that names a missing file with AssemblyReadError, naming it as the manifest wrote it, and never skips it', () => {
    const dir = copyFixture();
    fs.unlinkSync(path.join(dir, 'app%2FSales.cli-input.json'));
    const caught = thrownBy(() => readAssembly(dir));
    expect(caught).toBeInstanceOf(AssemblyReadError);
    expect((caught as AssemblyReadError).file).toBe('app%2FSales.cli-input.json');
    expect((caught as Error).message).toBe(
      'manifest names app%2FSales.cli-input.json but the file is missing; re-run synth',
    );
  });

  itNonRoot('refuses an entry file it cannot read with the errno, by name', () => {
    expect(process.getuid?.()).not.toBe(0);
    const dir = copyFixture();
    fs.chmodSync(path.join(dir, 'app%2FOrders.cli-input.json'), 0o000);
    expect(thrownBy(() => readAssembly(dir))?.message).toBe(
      'app%2FOrders.cli-input.json: cannot read (EACCES)',
    );
  });

  it('checks the shape of every entry before it opens a file: duplicate, reserved and malformed names, a malformed constructPath or dependsOn and a missing files key are not recognized even when an earlier entry file is missing', () => {
    const dir = copyFixture();
    const m = readManifest(dir);
    // The first entry's file is missing: that alone is an AssemblyReadError, so a not-recognized refusal below can only come from the shape check.
    fs.unlinkSync(path.join(dir, 'app%2FOrders.cli-input.json'));
    const cases: Array<[string, (copy: MutableManifest) => void]> = [
      [
        'a name under two entries',
        (c) => {
          c.resources[1].files.cliInput = c.resources[0].files.template;
        },
      ],
      [
        'a name twice under one entry',
        (c) => {
          c.resources[1].files.template = c.resources[1].files.cliInput;
        },
      ],
      [
        'a name that differs from another only in case',
        (c) => {
          c.resources[1].files.template = 'APP%2FSALES.CLI-INPUT.JSON';
        },
      ],
      [
        'the reserved manifest.json',
        (c) => {
          c.resources[1].files.template = 'manifest.json';
        },
      ],
      [
        'the reserved manifest.json in other case',
        (c) => {
          c.resources[1].files.template = 'Manifest.json';
        },
      ],
      [
        'the reserved .gitignore',
        (c) => {
          c.resources[1].files.template = '.gitignore';
        },
      ],
      [
        'the reserved half-written marker',
        (c) => {
          c.resources[1].files.template = '.cfq-pending.json';
        },
      ],
      [
        'a non-array resources',
        (c) => {
          (c as Record<string, unknown>).resources = {};
        },
      ],
      [
        'a files value that is not a string',
        (c) => {
          c.resources[1].files.template = 7;
        },
      ],
      [
        'a files map with no template key',
        (c) => {
          delete c.resources[1].files.template;
        },
      ],
      [
        'a files map with no cliInput key',
        (c) => {
          delete c.resources[1].files.cliInput;
        },
      ],
      [
        'a dependsOn that is a string',
        (c) => {
          c.resources[1].dependsOn = 'app/Orders';
        },
      ],
      [
        'a dependsOn that is a number',
        (c) => {
          c.resources[1].dependsOn = 5;
        },
      ],
      [
        'a dependsOn with a member that is not a string',
        (c) => {
          c.resources[1].dependsOn = ['app/Orders', 7];
        },
      ],
      [
        'an entry with no constructPath',
        (c) => {
          delete c.resources[1].constructPath;
        },
      ],
      [
        'an empty constructPath',
        (c) => {
          c.resources[1].constructPath = '';
        },
      ],
      [
        'two entries with one constructPath',
        (c) => {
          c.resources[1].constructPath = c.resources[0].constructPath;
        },
      ],
    ];
    for (const [label, mutate] of cases) {
      const copy = JSON.parse(JSON.stringify(m)) as MutableManifest;
      mutate(copy);
      writeManifest(dir, copy);
      expect({ label, message: thrownBy(() => readAssembly(dir))?.message }).toEqual({
        label,
        message: notRecognized(dir),
      });
    }
    // The unmodified manifest over the same directory is the AssemblyReadError, so the shape check is what refused the cases above.
    writeManifest(dir, m);
    expect(() => readAssembly(dir)).toThrow(AssemblyReadError);
  });

  it('carries the datasets map and outputColumns through unread', () => {
    const asm = readAssembly(FIXTURE);
    expect(asm.resources[1].entry.datasets).toEqual({ Orders: { resourceId: 'orders-ds' } });
    expect(asm.resources[0].entry.outputColumns).toEqual([
      { name: 'order_id', qsType: 'STRING' },
      { name: 'amount', qsType: 'DECIMAL' },
    ]);
    expect(asm.resources[0].entry.datasets).toBeUndefined();
  });

  it('ignores the .gitignore synth writes into the assembly: only the files the manifest names are read', () => {
    const dir = copyFixture();
    fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
    const asm = readAssembly(dir);
    expect(asm.resources.map((r) => r.entry.constructPath)).toEqual(['app/Orders', 'app/Sales']);
  });

  it('refuses an entry whose type is not a known ResourceType', () => {
    const dir = copyFixture();
    const m = readManifest(dir);
    m.resources[0].resourceType = 'Widget';
    writeManifest(dir, m);
    expect(() => readAssembly(dir)).toThrow(/app\/Orders: unknown resource type "Widget"/);
  });

  it('refuses a dependsOn that names no entry', () => {
    const dir = copyFixture();
    const m = readManifest(dir);
    m.resources[1].dependsOn = ['app/Nope'];
    writeManifest(dir, m);
    expect(() => readAssembly(dir)).toThrow(
      /app\/Sales depends on "app\/Nope", which is not in the manifest/,
    );
  });

  it('keeps a manifest identity when present and refuses one without a partition', () => {
    const dir = copyFixture();
    const m = readManifest(dir);
    m.identity = { awsAccountId: '123456789012', region: 'us-east-1', partition: 'aws' };
    writeManifest(dir, m);
    expect(readAssembly(dir).manifest.identity).toEqual({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      partition: 'aws',
    });
    m.identity = { region: 'us-east-1' };
    writeManifest(dir, m);
    expect(() => readAssembly(dir)).toThrow(
      /manifest\.json: "identity" must carry a string "partition"/,
    );
  });

  it('refuses a manifest.json that is not valid JSON with the one named text for that cause', () => {
    const dir = copyFixture();
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ "version": 1, "resources": [');
    expect(thrownBy(() => readAssembly(dir))?.message).toBe(
      `${path.resolve(dir)}${path.sep}manifest.json is not valid JSON; remove the directory's cfq files yourself or choose another outdir`,
    );
  });

  it('applies the reader rules to every files value: a plain basename in the encoder alphabet naming a regular file, so a climbing value never reaches a join and a link under a manifest-named name, live or dangling, is never followed', () => {
    const dir = copyFixture();
    const m = readManifest(dir);
    // A value with a separator, one that climbs, one that is only dots, and one outside the alphabet: refused by name before anything is opened.
    for (const bad of [
      'sub/app%2FOrders.cli-input.json',
      '../app%2FOrders.cli-input.json',
      '..',
      'app Orders.cli-input.json',
    ]) {
      const copy = JSON.parse(JSON.stringify(m)) as MutableManifest;
      copy.resources[0].files.cliInput = bad;
      writeManifest(dir, copy);
      expect(() => readAssembly(dir)).toThrow(notRecognized(dir));
    }
    // A live symlink under a manifest-named name, a dangling one, and a directory under one, are not regular files: refused and
    // never followed (a link's target is never looked at, so a dangling link is not a missing file).
    writeManifest(dir, m);
    const outside = tempDir('cfq-asm-outside-');
    fs.copyFileSync(
      path.join(FIXTURE, 'app%2FOrders.template.json'),
      path.join(outside, 'elsewhere.json'),
    );
    fs.unlinkSync(path.join(dir, 'app%2FOrders.template.json'));
    fs.symlinkSync(
      path.join(outside, 'elsewhere.json'),
      path.join(dir, 'app%2FOrders.template.json'),
    );
    expect(() => readAssembly(dir)).toThrow(notRecognized(dir));
    fs.unlinkSync(path.join(dir, 'app%2FOrders.template.json'));
    fs.symlinkSync(path.join(dir, 'nowhere.json'), path.join(dir, 'app%2FOrders.template.json'));
    const dangling = thrownBy(() => readAssembly(dir));
    expect(dangling).not.toBeInstanceOf(AssemblyReadError);
    expect(dangling?.message).toBe(notRecognized(dir));
    fs.unlinkSync(path.join(dir, 'app%2FOrders.template.json'));
    fs.mkdirSync(path.join(dir, 'app%2FOrders.template.json'));
    expect(() => readAssembly(dir)).toThrow(notRecognized(dir));
  });

  it('hands the file system no path outside the assembly directory, whether the read succeeds or a climbing value is refused', () => {
    const dir = copyFixture();
    const resolved = path.resolve(dir);
    const seen: string[] = [];
    const watched = [
      'lstatSync',
      'statSync',
      'openSync',
      'readFileSync',
      'existsSync',
      'accessSync',
      'readdirSync',
    ] as const;
    for (const name of watched) {
      const original = realFs[name] as unknown as (...args: unknown[]) => unknown;
      jest.spyOn(realFs, name).mockImplementation(((...args: unknown[]) => {
        if (typeof args[0] === 'string') seen.push(args[0]);
        return original.apply(realFs, args);
      }) as never);
    }
    const loaded = readAssembly(dir).resources.length;
    const m = readManifest(dir);
    m.resources[0].files.cliInput = '../app%2FOrders.cli-input.json';
    writeManifest(dir, m);
    const refused = thrownBy(() => readAssembly(dir))?.message;
    jest.restoreAllMocks();
    expect(loaded).toBe(2);
    expect(refused).toBe(notRecognized(dir));
    // The spy saw the reads: the manifest and every entry file were opened under the directory.
    expect(seen).toContain(path.join(resolved, 'manifest.json'));
    for (const f of fs.readdirSync(FIXTURE).filter((n) => n !== 'manifest.json'))
      expect(seen).toContain(path.join(resolved, f));
    const outside = seen.filter((p) => !p.startsWith(resolved + path.sep) && p !== resolved);
    expect(outside).toEqual([]);
  });

  it('multi-byte UTF-8 file bodies hash and decode the same bytes', () => {
    const dir = copyFixture();
    const name = 'app%2FSales.cli-input.json';
    const body = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Record<
      string,
      unknown
    >;
    // Two-, three- and four-byte sequences: the decoded text is shorter than the byte count, so a hash over the wrong unit would disagree with the sidecar's.
    const multiByte = 'café 日本語 😀';
    body['Name'] = multiByte;
    fs.writeFileSync(path.join(dir, name), JSON.stringify(body, null, 2), 'utf8');
    const files: Record<string, string> = {};
    for (const f of fs.readdirSync(dir)) {
      files[f] = createHash('sha256')
        .update(fs.readFileSync(path.join(dir, f)))
        .digest('hex');
    }
    fs.writeFileSync(
      path.join(dir, 'manifest.run.json'),
      JSON.stringify({ version: 1, run: 'run-1', files }),
    );
    const asm = readAssembly(dir);
    expect(asm.resources[1].cliInput['Name']).toBe(multiByte);
    expect(asm.resources[1].cliInput['DashboardId']).toBe('sales-dash');
  });

  it('a file swapped after the manifest check is refused as a concurrent synth', () => {
    const dir = copyFixture();
    writeRunSidecar(dir);
    const swapped = path.join(dir, 'app%2FSales.cli-input.json');
    // Stands in for a second synth: core's check has just passed, and the bytes change before the CLI opens the file.
    mockAfterManifestCheck = () => {
      const body = JSON.parse(fs.readFileSync(swapped, 'utf8')) as Record<string, unknown>;
      body['DashboardId'] = 'swapped-dash';
      fs.writeFileSync(swapped, JSON.stringify(body, null, 2), 'utf8');
    };
    expect(thrownBy(() => readAssembly(dir))?.message).toBe(concurrentSynthText(path.resolve(dir)));
  });

  it('an assembly without a run sidecar is read as before', () => {
    const dir = copyFixture();
    const swapped = path.join(dir, 'app%2FSales.cli-input.json');
    const swap = (): void => {
      const body = JSON.parse(fs.readFileSync(swapped, 'utf8')) as Record<string, unknown>;
      body['DashboardId'] = 'swapped-dash';
      fs.writeFileSync(swapped, JSON.stringify(body, null, 2), 'utf8');
    };
    // No sidecar: nothing to compare against, the swapped bytes are read as today.
    mockAfterManifestCheck = swap;
    expect(readAssembly(dir).resources[1].cliInput['DashboardId']).toBe('swapped-dash');
    // A sidecar that does not list the file read: the name is unlisted, so it reads as before.
    const other = copyFixture();
    writeRunSidecar(other, ['app%2FOrders.cli-input.json']);
    mockAfterManifestCheck = () => {
      const file = path.join(other, 'app%2FSales.cli-input.json');
      const body = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      body['DashboardId'] = 'swapped-dash';
      fs.writeFileSync(file, JSON.stringify(body, null, 2), 'utf8');
    };
    expect(readAssembly(other).resources[1].cliInput['DashboardId']).toBe('swapped-dash');
  });

  it('refuses an assembly that holds the half-written marker with the one unfinished-assembly text, whatever the manifest and the files say', () => {
    const dir = copyFixture();
    const marker = path.join(dir, '.cfq-pending.json');
    const text = unfinished(dir);
    // The same complete copy loads without the marker.
    expect(readAssembly(dir).resources).toHaveLength(2);
    // With the marker beside a complete manifest and every named file, it is refused.
    fs.writeFileSync(marker, '{"version":1,"pending":[]}');
    expect(() => readAssembly(dir)).toThrow(text);
    // The marker's content is never read.
    fs.writeFileSync(marker, 'not json at all');
    expect(() => readAssembly(dir)).toThrow(text);
    // An entry of any type under that name counts.
    fs.unlinkSync(marker);
    fs.mkdirSync(marker);
    expect(() => readAssembly(dir)).toThrow(text);
    // The marker is looked at before the manifest is opened: beside a manifest that does not parse it still wins.
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ "version": 1, "resources": [');
    expect(() => readAssembly(dir)).toThrow(text);
    // A first synth that died between the sidecar and the interim manifest leaves the marker and NO manifest: an unfinished
    // assembly, not an absent one.
    fs.unlinkSync(path.join(dir, 'manifest.json'));
    expect(thrownBy(() => readAssembly(dir))?.message).toBe(text);
  });

  it('refuses an interim assembly in cfq plan by name, before any AWS call', async () => {
    const dir = copyFixture();
    const m = readManifest(dir);
    writeManifest(dir, { ...m, complete: false, resources: [] });
    const text = unfinished(dir);
    const p = runPlan({ assembly: dir, out: path.join(dir, 'x.plan.json') });
    await expect(p).rejects.toBeInstanceOf(CliExitError);
    await expect(p).rejects.toThrow(text);
    // Nothing was written: the refusal precedes the plan file and every describe call.
    expect(fs.existsSync(path.join(dir, 'x.plan.json'))).toBe(false);
  });

  it('refuses an interim manifest (complete: false) as unfinished even without the marker, accepts true or absent, and does not recognize a non-boolean', () => {
    const dir = copyFixture();
    const text = unfinished(dir);
    const m = readManifest(dir);
    // The interim manifest synth writes first carries complete: false and no resources; a reader refuses it by that sign alone.
    writeManifest(dir, { ...m, complete: false, resources: [] });
    expect(() => readAssembly(dir)).toThrow(text);
    // The same sign over a full resource list is still unfinished: the files may be the previous run's.
    writeManifest(dir, { ...m, complete: false });
    expect(() => readAssembly(dir)).toThrow(text);
    // A final manifest carries true or omits the key.
    writeManifest(dir, { ...m, complete: true });
    expect(readAssembly(dir).resources).toHaveLength(2);
    writeManifest(dir, m);
    expect(readAssembly(dir).resources).toHaveLength(2);
    // Any other type is the not-recognized shape, never read as a boolean.
    for (const bad of ['false', 0, null, {}]) {
      writeManifest(dir, { ...m, complete: bad });
      expect(() => readAssembly(dir)).toThrow(notRecognized(dir));
    }
  });
});

describe('rows that need a non-root caller', () => {
  it('are registered as skipped with the reason when the process is root, and run otherwise', () => {
    const getuid = jest.spyOn(process, 'getuid').mockReturnValue(0);
    const asRoot = nonRootRow(process.getuid?.());
    expect(asRoot.register).toBe(it.skip);
    expect(asRoot.register).not.toBe(it);
    expect(asRoot.title('a row')).toBe(`a row [skipped: ${ROOT_SKIP_REASON}]`);
    getuid.mockReturnValue(1000);
    const asUser = nonRootRow(process.getuid?.());
    expect(asUser.register).toBe(it);
    expect(asUser.title('a row')).toBe('a row');
  });
});

describe('readJsonFile', () => {
  it('follows a symlink: the file a user names may be a link', () => {
    const dir = tempDir('cfq-json-');
    fs.writeFileSync(path.join(dir, 'real.json'), '{"a":1}');
    fs.symlinkSync(path.join(dir, 'real.json'), path.join(dir, 'link.json'));
    expect(readJsonFile(path.join(dir, 'link.json'))).toEqual({ a: 1 });
  });

  itNonRoot(
    'tells an absent file, an unreadable one and one that does not parse apart by text',
    () => {
      expect(process.getuid?.()).not.toBe(0);
      const dir = tempDir('cfq-json-');
      expect(thrownBy(() => readJsonFile(path.join(dir, 'gone.json'), 'app/Orders'))?.message).toBe(
        'gone.json: not found (referenced by app/Orders)',
      );
      fs.mkdirSync(path.join(dir, 'a-directory'));
      expect(thrownBy(() => readJsonFile(path.join(dir, 'a-directory')))?.message).toBe(
        'a-directory: cannot read (EISDIR)',
      );
      fs.writeFileSync(path.join(dir, 'secret.json'), '{}');
      fs.chmodSync(path.join(dir, 'secret.json'), 0o000);
      expect(thrownBy(() => readJsonFile(path.join(dir, 'secret.json')))?.message).toBe(
        'secret.json: cannot read (EACCES)',
      );
      fs.writeFileSync(path.join(dir, 'bad.json'), '{ "a": ');
      expect(thrownBy(() => readJsonFile(path.join(dir, 'bad.json')))?.message).toMatch(
        /^bad\.json: not valid JSON \(/,
      );
    },
  );
});
