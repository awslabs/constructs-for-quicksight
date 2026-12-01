// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { addProjectConfiguration, type Tree } from '@nx/devkit';
import { DEFAULT_DIRECTORY, dashboardGenerator } from '../src/generators/dashboard/generator';
import { MAX_DASHBOARD_NAME_LENGTH } from '../src/validate';
import { snapshot, textOf, workspaceWithApp } from './helpers/workspace';

const DIRECTORY = `apps/app/${DEFAULT_DIRECTORY}`;
const PROGRAM = `${DIRECTORY}/sales-overview.ts`;
const TEST = `${DIRECTORY}/sales-overview.test.ts`;

/** The files the run created under a dashboards directory, sorted. */
const created = (tree: Tree): string[] =>
  tree
    .listChanges()
    .filter((change) => change.type === 'CREATE' && change.path.includes('dashboards'))
    .map((change) => change.path)
    .sort();

describe('dashboard generator', () => {
  test('writes the program and its test under src/dashboards of the project, named for the dashboard', async () => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, { name: 'sales-overview', project: 'app' });
    expect(DEFAULT_DIRECTORY).toBe('src/dashboards');
    expect(created(tree)).toEqual([PROGRAM, TEST].sort());
  });

  test('puts the name into the construct ids, the resource ids and the titles of the program', async () => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, { name: 'sales-overview', project: 'app' });
    const program = textOf(tree, PROGRAM);
    for (const line of [
      "new DataSource(app, 'SalesOverviewWarehouse', {",
      "  resourceId: 'sales-overview-warehouse',",
      "  name: 'Sales overview warehouse',",
      "new DataSet(app, 'SalesOverviewSales', {",
      "  resourceId: 'sales-overview-sales',",
      "  name: 'Sales overview sales',",
      "new Dashboard(app, 'SalesOverview', {",
      "  resourceId: 'sales-overview',",
      "  name: 'Sales overview',",
    ]) {
      expect(program).toContain(line);
    }
    expect(program).toContain("} from '@cfq/core';");
    expect(program).not.toMatch(/<%|%>|__fileName__|__tmpl__/);
  });

  test('puts the name into the test, which loads the program beside it', async () => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, { name: 'sales-overview', project: 'app' });
    const body = textOf(tree, TEST);
    for (const line of [
      "describe('SalesOverview dashboard', () => {",
      "require('./sales-overview');",
      "'SalesOverviewWarehouse',",
      "'SalesOverviewSales',",
      "'SalesOverview',",
    ]) {
      expect(body).toContain(line);
    }
    expect(body).not.toMatch(/<%|%>|__fileName__|__tmpl__/);
  });

  test.each([
    'SalesOverview',
    'salesOverview',
    'sales_overview',
    'Sales overview',
    'sales-overview',
  ])('reads the name %j as the dashboard sales-overview', async (name) => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, { name, project: 'app', withTest: false });
    expect(created(tree)).toEqual([PROGRAM]);
    expect(textOf(tree, PROGRAM)).toContain("new Dashboard(app, 'SalesOverview', {");
  });

  test('withTest false writes no test, and leaves a test file that is already there as it is', async () => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, { name: 'sales-overview', project: 'app', withTest: false });
    expect(created(tree)).toEqual([PROGRAM]);

    const other = workspaceWithApp();
    other.write(TEST, 'mine');
    await dashboardGenerator(other, { name: 'sales-overview', project: 'app', withTest: false });
    expect(textOf(other, TEST)).toBe('mine');
    expect(other.exists(PROGRAM)).toBe(true);
  });

  test('writes into the directory given, read from the project root', async () => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, {
      name: 'sales-overview',
      project: 'app',
      directory: 'lib/views',
    });
    expect(tree.exists('apps/app/lib/views/sales-overview.ts')).toBe(true);
    expect(tree.exists('apps/app/lib/views/sales-overview.test.ts')).toBe(true);
    expect(tree.exists(PROGRAM)).toBe(false);
  });

  test('writes into the workspace root for a project whose root is the workspace', async () => {
    const tree = workspaceWithApp();
    addProjectConfiguration(tree, 'whole', { root: '.' });
    await dashboardGenerator(tree, { name: 'orders', project: 'whole', withTest: false });
    expect(tree.exists('src/dashboards/orders.ts')).toBe(true);
    expect(textOf(tree, 'src/dashboards/orders.ts')).toContain("new Dashboard(app, 'Orders', {");
  });

  test('refuses a project the workspace does not have, names it, and writes nothing', async () => {
    const tree = workspaceWithApp();
    const before = snapshot(tree);
    await expect(
      dashboardGenerator(tree, { name: 'sales-overview', project: 'nope' }),
    ).rejects.toThrow('The Nx project "nope" does not exist. The workspace has: app.');
    expect(snapshot(tree)).toEqual(before);
  });

  test.each([
    '',
    '1abc',
    'a/b',
    '../x',
    "a'b",
    'a"b',
    'a b!',
    'sales--overview',
    'sales-',
    ' sales',
    'a\nb',
    '<%= 1 %>',
    'a\\b',
    '$(id)',
    `caf${String.fromCharCode(0xe9)}`,
    'x'.repeat(MAX_DASHBOARD_NAME_LENGTH + 1),
  ])('refuses the name %j and writes nothing', async (name) => {
    const tree = workspaceWithApp();
    const before = snapshot(tree);
    await expect(dashboardGenerator(tree, { name, project: 'app' })).rejects.toThrow(
      'is not a usable dashboard name',
    );
    expect(snapshot(tree)).toEqual(before);
  });

  test.each(['a', 'x'.repeat(MAX_DASHBOARD_NAME_LENGTH), 'Q4 report', 'sales_overview_2'])(
    'accepts the name %j',
    async (name) => {
      const tree = workspaceWithApp();
      await dashboardGenerator(tree, { name, project: 'app', withTest: false });
      expect(created(tree)).toHaveLength(1);
    },
  );

  test.each(['', '..', '../x', '/abs', 'C:\\x', 'a/../../b', 'a\\..\\..\\b'])(
    'refuses the directory %j, which is not inside the project, and writes nothing',
    async (directory) => {
      const tree = workspaceWithApp();
      const before = snapshot(tree);
      await expect(
        dashboardGenerator(tree, { name: 'sales-overview', project: 'app', directory }),
      ).rejects.toThrow('is not a directory inside the project');
      expect(snapshot(tree)).toEqual(before);
    },
  );

  test.each([
    ['./src/x', 'apps/app/src/x'],
    ['a/../b', 'apps/app/b'],
    ['.', 'apps/app'],
  ])('reads the directory %j as %s', async (directory, resolved) => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, { name: 'orders', project: 'app', directory, withTest: false });
    expect(tree.exists(`${resolved}/orders.ts`)).toBe(true);
  });

  test('never overwrites a program that exists', async () => {
    const tree = workspaceWithApp();
    tree.write(PROGRAM, 'mine');
    await expect(
      dashboardGenerator(tree, { name: 'sales-overview', project: 'app' }),
    ).rejects.toThrow(`${PROGRAM} already exists`);
    expect(textOf(tree, PROGRAM)).toBe('mine');
    expect(tree.exists(TEST)).toBe(false);
  });

  test('never overwrites a test that exists, and writes no program either', async () => {
    const tree = workspaceWithApp();
    tree.write(TEST, 'mine');
    await expect(
      dashboardGenerator(tree, { name: 'sales-overview', project: 'app' }),
    ).rejects.toThrow(`${TEST} already exists`);
    expect(textOf(tree, TEST)).toBe('mine');
    expect(tree.exists(PROGRAM)).toBe(false);
  });

  test('a second dashboard of another name sits beside the first with no id of the first in it', async () => {
    const tree = workspaceWithApp();
    await dashboardGenerator(tree, { name: 'sales-overview', project: 'app' });
    await dashboardGenerator(tree, { name: 'orders', project: 'app' });
    const orders = textOf(tree, `${DIRECTORY}/orders.ts`);
    expect(orders).toContain("new Dashboard(app, 'Orders', {");
    expect(orders).not.toContain('sales-overview');
    expect(orders).not.toContain('SalesOverview');
  });

  describe('a name that the project already uses', () => {
    const OTHER = 'apps/app/lib/views/sales-overview.ts';
    const ELSEWHERE = { project: 'app', directory: 'lib/views' };
    const WITHOUT_TEST = { name: 'sales-overview', project: 'app', withTest: false };
    const SPELLINGS = ['SalesOverview', 'sales_overview', 'Sales overview', 'salesOverview'];
    const LEFT_OUT = [
      'apps/app/lib/a.d.ts',
      'apps/app/node_modules/pkg/a.ts',
      'apps/app/.git/a.ts',
      'apps/app/docs/a.md',
      'libs/other/a.ts',
    ];

    /** The program the generator writes for sales-overview, read from a tree of its own. */
    async function generatedProgram(): Promise<string> {
      const tree = workspaceWithApp();
      await dashboardGenerator(tree, WITHOUT_TEST);
      return textOf(tree, PROGRAM);
    }

    /** The refusal that a run for sales-overview meets in a project holding `text` at `path`, or undefined when it writes. */
    async function refusalWith(path: string, text: string): Promise<string | undefined> {
      const tree = workspaceWithApp();
      tree.write(path, text);
      try {
        await dashboardGenerator(tree, WITHOUT_TEST);
        return undefined;
      } catch (error) {
        return (error as Error).message;
      }
    }

    test('is refused in another directory, names the file, and writes nothing', async () => {
      const tree = workspaceWithApp();
      await dashboardGenerator(tree, { name: 'sales-overview', project: 'app' });
      const before = snapshot(tree);
      const again = dashboardGenerator(tree, { name: 'sales-overview', ...ELSEWHERE });
      await expect(again).rejects.toThrow(`"sales-overview" is already used by ${PROGRAM}`);
      expect(snapshot(tree)).toEqual(before);
      expect(tree.exists(OTHER)).toBe(false);
    });

    test.each(SPELLINGS)('is refused as %j, which gives the same ids', async (name) => {
      const tree = workspaceWithApp();
      await dashboardGenerator(tree, { name: 'sales-overview', project: 'app' });
      const again = dashboardGenerator(tree, { name, ...ELSEWHERE });
      await expect(again).rejects.toThrow(`is already used by ${PROGRAM}`);
    });

    test('lets another name through in another directory, with ids of its own', async () => {
      const tree = workspaceWithApp();
      await dashboardGenerator(tree, { name: 'sales-overview', project: 'app' });
      await dashboardGenerator(tree, { name: 'orders', ...ELSEWHERE });
      const orders = textOf(tree, 'apps/app/lib/views/orders.ts');
      expect(orders).toContain("new Dashboard(app, 'Orders', {");
      expect(orders).not.toContain('SalesOverview');
      expect(orders).not.toContain('sales-overview');
    });

    test.each(['"', '`'])('finds a declaration written with the quote %s', async (quote) => {
      const program = (await generatedProgram()).replace(/'/g, quote);
      const refusal = await refusalWith('apps/app/lib/a.ts', program);
      expect(refusal).toContain('is already used by apps/app/lib/a.ts');
    });

    /** The program with its dashboard declaration over several lines and in a scope that is a property. */
    function laidOut(program: string): string {
      const from = "new Dashboard(app, 'SalesOverview', {\n  resourceId:";
      const to = "new Dashboard(\n  this.app,\n  'SalesOverview',\n  {\n    resourceId:";
      return program.replace(from, to);
    }

    test('finds the construct id of a declaration that is over several lines', async () => {
      const laid = laidOut(await generatedProgram());
      const program = laid.replace("resourceId: 'sales-overview',", "resourceId: 'renamed',");
      expect(program).toContain("new Dashboard(\n  this.app,\n  'SalesOverview',\n  {");
      const refusal = await refusalWith('apps/app/lib/a.ts', program);
      expect(refusal).toContain('is already used by apps/app/lib/a.ts');
    });

    test('finds the resource id of a declaration that is over several lines', async () => {
      const laid = laidOut(await generatedProgram());
      const program = laid.replace("'SalesOverview',\n  {", "'Renamed',\n  {");
      expect(program).toContain("'Renamed',\n  {\n    resourceId: 'sales-overview',");
      const refusal = await refusalWith('apps/app/lib/a.ts', program);
      expect(refusal).toContain('is already used by apps/app/lib/a.ts');
    });

    test('reads a file of 1,000,000 bytes and leaves out one of 1,000,001 bytes', async () => {
      const program = await generatedProgram();
      const spaces = (bytes: number): string => ' '.repeat(bytes - Buffer.byteLength(program));
      const atLimit = await refusalWith('apps/app/lib/a.ts', program + spaces(1_000_000));
      const overLimit = await refusalWith('apps/app/lib/a.ts', program + spaces(1_000_001));
      expect(atLimit).toContain('is already used by apps/app/lib/a.ts');
      expect(overLimit).toBeUndefined();
    });

    test('finds the resource id when the construct id was renamed', async () => {
      const generated = await generatedProgram();
      const program = generated.replace("'SalesOverview'", "'Renamed'");
      expect(program).toContain("new Dashboard(app, 'Renamed', {");
      const refusal = await refusalWith('apps/app/lib/a.ts', program);
      expect(refusal).toContain('is already used by apps/app/lib/a.ts');
    });

    test('finds the construct id when the resource id was renamed', async () => {
      const generated = await generatedProgram();
      const program = generated.replace("resourceId: 'sales-overview',", "resourceId: 'renamed',");
      expect(program).toContain("resourceId: 'renamed',");
      const refusal = await refusalWith('apps/app/lib/a.ts', program);
      expect(refusal).toContain('is already used by apps/app/lib/a.ts');
    });

    test('lets the name through when the file declares other ids', async () => {
      const generated = await generatedProgram();
      const first = generated.replace("'SalesOverview'", "'Orders'");
      const renamed = first.replace("resourceId: 'sales-overview',", "resourceId: 'orders',");
      expect(renamed).toContain("new Dashboard(app, 'Orders', {");
      const refusal = await refusalWith('apps/app/lib/a.ts', renamed);
      expect(refusal).toBeUndefined();
    });

    test.each(LEFT_OUT)('leaves %s out of the search', async (path) => {
      const program = await generatedProgram();
      expect(await refusalWith(path, program)).toBeUndefined();
    });
  });
});
