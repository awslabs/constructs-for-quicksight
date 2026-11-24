// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import { TOOLS } from '../src/server';

const toolsDir = path.resolve(__dirname, '..', 'src', 'tools');
// `@cfq/cli` and every deeper specifier are network imports (the barrel loads the AWS SDK), except the one SDK-free subpath `@cfq/cli/paths`.
const networkImport =
  /from ['"](@cfq\/cli(?!\/paths['"])[^'"]*|@aws-sdk\/[^'"]+|node:https?|https?|node:net|net|node:dgram|dgram)['"]/;

function source(name: string): string {
  return fs.readFileSync(path.join(toolsDir, `${name}.ts`), 'utf8');
}

describe('network boundary', () => {
  test('planted controls: the regex matches a real @cfq/cli import and spares @cfq/cli/paths alone', () => {
    expect(networkImport.test(source('synth_cli_plan'))).toBe(true);
    expect(networkImport.test("import { runPlan } from '@cfq/cli';")).toBe(true);
    // The one allowance.
    expect(networkImport.test("import { confinePath, PlanPathError } from '@cfq/cli/paths';")).toBe(
      false,
    );
    // A prefix is not the allowance.
    expect(networkImport.test("import { x } from '@cfq/cli/pathsish';")).toBe(true);
    // A deep path is not the allowance either.
    expect(networkImport.test("import { x } from '@cfq/cli/lib/paths';")).toBe(true);
  });

  test('plan_file.ts imports exactly one @cfq/cli specifier, @cfq/cli/paths, so it stays on the no-network list', () => {
    const planFile = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'plan_file.ts'), 'utf8');
    const cliImports = [...planFile.matchAll(/from ['"](@cfq\/cli[^'"]*)['"]/g)].map((m) => m[1]);
    expect(cliImports).toEqual(['@cfq/cli/paths']);
  });

  test('offline tools import nothing that can reach the network', () => {
    const offline = TOOLS.filter((t) => t.network === 'none').map((t) => t.name);
    expect(offline.sort()).toEqual([
      'check_expression',
      'infer_types',
      'lineage_markdown',
      'lineage_payload',
      'lineage_url',
      'render_formula',
      'simulate_dataprep',
      'validate_definition',
    ]);
    for (const name of offline) {
      expect({ name, matches: networkImport.test(source(name)) }).toEqual({ name, matches: false });
    }
  });

  test('network tools are exactly the three the README documents, with the right class', () => {
    const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t.network]));
    expect(byName.synth_cli_plan).toBe('read');
    expect(byName.import_dashboard).toBe('read');
    expect(byName.apply).toBe('write');
    expect(TOOLS.filter((t) => t.network === 'write').every((t) => t.requiresAllowApply)).toBe(
      true,
    );
  });

  test('server.ts, result.ts, plan_file.ts and the other shared modules import no network module either', () => {
    // plan_file.ts is on this list because it imports confinePath and PlanPathError from @cfq/cli/paths,
    // the cli's SDK-free subpath, the one @cfq/cli specifier the regex spares.
    for (const f of [
      'server.ts',
      'result.ts',
      'limits.ts',
      'schemas.ts',
      'plan_file.ts',
      'bin.ts',
      'tools/render_worker.js',
      'tools/out_file.ts',
    ]) {
      expect({
        f,
        matches: networkImport.test(
          fs.readFileSync(path.resolve(__dirname, '..', 'src', f), 'utf8'),
        ),
      }).toEqual({ f, matches: false });
    }
  });
});
