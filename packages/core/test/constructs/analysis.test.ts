// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Analysis } from '../../src/constructs/analysis';
import { QuickSightApp } from '../../src/constructs/app';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { CliOperation } from '../../src/constructs/resource';
import { QsType } from '../../src/types';

describe('Analysis', () => {
  const app = new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1' });
  const source = new DataSource(app, 'W', { resourceId: 'W', name: 'W', typeProp: 'ATHENA' });
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
  });
  const a = new Analysis(app, 'Explore', {
    resourceId: 'Explore',
    name: 'Explore',
    dataSets: [{ identifier: 'Orders', dataSet: orders }],
    definition: { sheets: [{ sheetId: 's', name: 's' }], dataSetIdentifierDeclarations: [] },
    tags: { team: 'bi' },
  });

  it('renders create and update inputs with the analysis field lists', () => {
    const create = a.toCliInput(CliOperation.CREATE);
    expect(create).toMatchSnapshot();
    expect(Object.keys(create).sort()).toEqual([
      'AnalysisId',
      'AwsAccountId',
      'Definition',
      'Name',
      'Tags',
      'ValidationStrategy',
    ]);
    expect(Object.keys(a.toCliInput(CliOperation.UPDATE)).sort()).toEqual([
      'AnalysisId',
      'AwsAccountId',
      'Definition',
      'Name',
      'ValidationStrategy',
    ]);
  });
  it('refuses the ${dashboard_self_url} placeholder at construction: no public page gives an analysis console URL, and a dashboard URL built from the analysis id would be a wrong link', () => {
    const before = app.resources();
    const withLink = (content: string) => ({
      sheets: [{ sheetId: 's', name: 's', textBoxes: [{ sheetTextBoxId: 't', content }] }],
      dataSetIdentifierDeclarations: [],
    });
    expect(
      () =>
        new Analysis(app, 'Linked', {
          resourceId: 'Linked',
          name: 'Linked',
          definition: withLink('<a href="${dashboard_self_url}#s2">next</a>'),
        }),
    ).toThrow(
      'Linked: the definition carries ${dashboard_self_url}, which an Analysis cannot substitute: no public page gives an analysis console URL; remove it, or write a token of your own and give its value in placeholders',
    );
    expect(app.resources()).toEqual(before);
    // The substitution is one pass and never scans a replacement, so a placeholder VALUE that carries the token would write it as
    // it stands: the same link, broken. It is refused at construction too, naming the key.
    expect(
      () =>
        new Analysis(app, 'Smuggled', {
          resourceId: 'Smuggled',
          name: 'Smuggled',
          definition: withLink('${nav}'),
          placeholders: { '${nav}': '<a href="${dashboard_self_url}#s2">next</a>' },
        }),
    ).toThrow(
      'Smuggled: the value of placeholder ${nav} carries ${dashboard_self_url}, which an Analysis cannot substitute',
    );
    expect(app.node.tryFindChild('Smuggled')).toBeUndefined();
    expect(app.resources()).toEqual(before);
    // Without the placeholder the text is kept as written, and a user placeholder still works.
    const plain = new Analysis(app, 'Plain', {
      resourceId: 'Plain',
      name: 'Plain',
      definition: withLink('see ${brand}'),
      placeholders: { '${brand}': 'Example Co' },
    });
    expect(plain.toDefinition().Sheets[0].TextBoxes[0].Content).toBe('see Example Co');
  });
  it('has no publish options, link sharing or self URL member, and the analysis ARN segment', () => {
    // The Analysis create input carries no publish options (DashboardPublishOptions is the Dashboard's member).
    expect(a.toCliInput(CliOperation.CREATE)).not.toHaveProperty('DashboardPublishOptions');
    expect(a.toCloudFormation().properties).not.toHaveProperty('DashboardPublishOptions');
    expect(a.toDefinition()).not.toHaveProperty('DashboardPublishOptions');
    // selfUrl() is the Dashboard's: an Analysis carries no such public member.
    expect('selfUrl' in a).toBe(false);
    expect(a.arn).toBe('arn:aws:quicksight:us-east-1:123456789012:analysis/Explore');
    expect(a.toCloudFormation().cfnType).toBe('AWS::QuickSight::Analysis');
    expect(a.toCloudFormation().properties).toEqual({
      AwsAccountId: '123456789012',
      AnalysisId: 'Explore',
      Name: 'Explore',
      Definition: a.toDefinition(),
      ValidationStrategy: { Mode: 'STRICT' },
      Tags: [{ Key: 'team', Value: 'bi' }],
    });
    expect(a.datasets()).toEqual([orders]);
    expect(a.dependencies()).toEqual([orders]);
  });
  it('is constructible with its required props alone and binds a placeholder declaration through a dataSets entry whose identifier defaults to the construct id', () => {
    const b = new Analysis(app, 'Bare', {
      resourceId: 'Bare',
      name: 'Bare',
      dataSets: [{ dataSet: orders }],
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [
          { identifier: 'Orders', dataSetArn: '${cfq:dataset:Orders}' },
        ],
      },
      themeArn: 'arn:aws:quicksight::aws:theme/MIDNIGHT',
    });
    expect(b.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Orders', DataSetArn: orders.arn },
    ]);
    expect(b.toCliInput(CliOperation.CREATE).ThemeArn).toBe(
      'arn:aws:quicksight::aws:theme/MIDNIGHT',
    );
    expect(b.dependencies()).toEqual([orders]);
    // A refused construction leaves no node: the name refusal takes the Analysis out of the tree again.
    const before = app.resources();
    expect(
      () =>
        new Analysis(app, 'NoName', {
          resourceId: 'NoName',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        } as never),
    ).toThrow('NoName: name must be 1 to 2048 characters');
    expect(app.resources()).toEqual(before);
  });
  it('refuses a data set of another app with the foreign-app text even when the definition declares a real arn for it, a placeholders key inside a declared arn, and a declaration arn that is no string', () => {
    const before = app.resources();
    // The same account in another region: the other app's DataSet renders an arn that differs from the one the definition declares.
    const other = new QuickSightApp({ awsAccountId: '123456789012', region: 'eu-west-1' });
    const otherSource = new DataSource(other, 'W', {
      resourceId: 'W',
      name: 'W',
      typeProp: 'ATHENA',
    });
    const foreign = new DataSet(other, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: otherSource,
      table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    const ownArn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
    expect(
      () =>
        new Analysis(app, 'Foreign', {
          resourceId: 'Foreign',
          name: 'Foreign',
          dataSets: [{ identifier: 'Orders', dataSet: foreign }],
          definition: {
            sheets: [],
            dataSetIdentifierDeclarations: [{ identifier: 'Orders', dataSetArn: ownArn }],
          },
        }),
    ).toThrow('Foreign: depends on Orders, which belongs to a different QuickSightApp');
    expect(app.node.tryFindChild('Foreign')).toBeUndefined();
    // A key that sits inside a declared arn is never substituted, so it is refused where it would reach the service as written.
    const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/${tenant}';
    expect(
      () =>
        new Analysis(app, 'Declared', {
          resourceId: 'Declared',
          name: 'Declared',
          definition: {
            sheets: [],
            dataSetIdentifierDeclarations: [{ identifier: 'ext', dataSetArn: external }],
          },
          placeholders: { '${tenant}': 'T' },
        }),
    ).toThrow(
      'Declared: placeholder ${tenant} appears in the dataset arn of declaration ext, which is never substituted; write the arn out',
    );
    expect(app.node.tryFindChild('Declared')).toBeUndefined();
    // A declaration whose arn is no string is refused before the node exists, by name, where `startsWith` on it would throw.
    expect(
      () =>
        new Analysis(app, 'NullArn', {
          resourceId: 'NullArn',
          name: 'NullArn',
          definition: {
            sheets: [],
            dataSetIdentifierDeclarations: [{ identifier: 'x', dataSetArn: null }],
          } as never,
        }),
    ).toThrow(
      'NullArn: the definition declares dataset "x" with a dataSetArn that is not a string',
    );
    expect(app.resources()).toEqual(before);
  });
  it('renders the placeholders, the validation strategy and the definition it checked: a map or struct changed after construction changes nothing', () => {
    const placeholders: { [name: string]: string } = { '${brand}': 'Example Co' };
    const validationStrategy = { mode: 'LENIENT' };
    const definition = {
      sheets: [
        {
          sheetId: 's',
          name: 's',
          textBoxes: [{ sheetTextBoxId: 't', content: 'Welcome to ${brand}' }],
        },
      ],
      dataSetIdentifierDeclarations: [],
    };
    const frozen = new Analysis(app, 'Frozen', {
      resourceId: 'Frozen',
      name: 'Frozen',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition,
      placeholders,
      validationStrategy: validationStrategy as never,
    });
    const rendered = () =>
      JSON.stringify([
        frozen.toCliInput(CliOperation.CREATE),
        frozen.toCliInput(CliOperation.UPDATE),
        frozen.toCloudFormation(),
      ]);
    const before = rendered();
    expect(before).toContain('Welcome to Example Co');
    expect(before).toContain('LENIENT');
    placeholders['${brand}'] = 'Changed Co';
    placeholders['${late}'] = 'x';
    validationStrategy.mode = 'STRICT';
    definition.sheets[0].textBoxes[0].content = 'Late edit';
    expect(rendered()).toBe(before);
  });
  it('refuses a definition that is not plain data by name and leaves no node', () => {
    const before = app.resources();
    expect(
      () =>
        new Analysis(app, 'Loose', {
          resourceId: 'Loose',
          name: 'Loose',
          dataSets: [{ identifier: 'Orders', dataSet: orders }],
          definition: {
            sheets: [{ sheetId: 's', name: 's', extra: { fn: () => 1 } }],
            dataSetIdentifierDeclarations: [],
          } as never,
        }),
      // The refusal names the value inside the member, two levels deep, not the member alone.
    ).toThrow(
      /Loose: definition must be plain data \(objects, arrays and scalars\); definition: \$\.sheets\[0\]\.extra\.fn is a function/,
    );
    expect(app.node.tryFindChild('Loose')).toBeUndefined();
    expect(app.resources()).toEqual(before);
  });
});
