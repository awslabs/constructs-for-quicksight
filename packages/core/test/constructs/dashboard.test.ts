// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Construct } from 'constructs';
import { Analysis } from '../../src/constructs/analysis';
import { QuickSightApp } from '../../src/constructs/app';
import { Dashboard, DEFAULT_ANALYSIS_DEFAULTS_JSON } from '../../src/constructs/dashboard';
import { DataSet } from '../../src/constructs/data-set';
import { DataSource } from '../../src/constructs/data-source';
import { DefinitionResource } from '../../src/constructs/definition-resource';
import type {
  DataSetDeclaration,
  DefinitionResourceProps,
} from '../../src/constructs/definition-resource';
import { Permissions, QuickSightActions } from '../../src/constructs/permissions';
import { RefreshSchedule } from '../../src/constructs/refresh-schedule';
import { CliOperation, ResourceType } from '../../src/constructs/resource';
import { Theme } from '../../src/constructs/theme';
import { RuleEngine } from '../../src/rules';
import type { IRule, RuleContext } from '../../src/rules';
import { CFQ_DATASET_008 } from '../../src/rules/dataset/CFQ-DATASET-008';
import * as scopes from '../../src/rules/dataset/scopes';
import { DataPrepSimulator, DataPrepV2, DataPrepVersion, JoinType } from '../../src/dataprep';
import type { IDataPrep } from '../../src/dataprep';
import {
  DuplicateDatasetIdentifierError,
  InAppDataSetArnError,
  InvalidDatasetIdentifierError,
} from '../../src/errors';
import { DashboardBehavior, DayOfTheWeek, SheetContentType } from '../../src/generated';
import { QsType, RuleSeverity } from '../../src/types';

/**
 * A definition resource that hands the base the declarations array itself, as a subclass written in another jsii language would:
 * the base cannot assume the props entries come first.
 */
class Probe extends DefinitionResource {
  constructor(
    scope: Construct,
    id: string,
    props: DefinitionResourceProps,
    declarations: DataSetDeclaration[],
  ) {
    super(scope, id, ResourceType.DASHBOARD, props, declarations);
  }
  protected arnKind(): string {
    return 'dashboard';
  }
  protected idFieldName(): string {
    return 'DashboardId';
  }
  protected _rawDefinition(): { [key: string]: unknown } {
    return { sheets: [] };
  }
  protected requestBody(): { [key: string]: unknown } {
    return {};
  }
  protected cfnProperties(): { [key: string]: unknown } {
    return {};
  }
}

function fixture(appProps = { awsAccountId: '123456789012', region: 'us-east-1' }) {
  const app = new QuickSightApp(appProps);
  const source = new DataSource(app, 'Warehouse', {
    resourceId: 'Warehouse',
    name: 'Warehouse',
    typeProp: 'REDSHIFT',
  });
  const table = { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] };
  const orders = new DataSet(app, 'Orders', {
    resourceId: 'Orders',
    name: 'Orders',
    dataSource: source,
    table,
  });
  return { app, source, table, orders };
}
const sheet = (id: string) => ({
  sheetId: id,
  name: id,
  textBoxes: [
    { sheetTextBoxId: 't', content: '<a href="${dashboard_self_url}#s2">next</a> ${brand}' },
  ],
});
// The dataset placeholder, spelled by hand here so the test does not depend on the helper it checks.
const placeholder = (identifier: string) => '${cfq:dataset:' + identifier + '}';
// The identifier is the declaration's, never the DataSet's resourceId. Most declarations below spell `identifier: 'Orders'`, which
// is also the construct id, so the default would give the same string; the refusal test below binds `orders_v2` to the same
// DataSet and defaults an identifier from the construct id.

describe('Dashboard', () => {
  it('declares datasets by identifier and ARN, applies defaults, substitutes placeholders', () => {
    const { app, orders } = fixture();
    const d = new Dashboard(app, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [sheet('s1')], dataSetIdentifierDeclarations: [] },
      placeholders: { '${brand}': 'Example Co' },
    });
    const def = d.toDefinition();
    expect(def.DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Orders', DataSetArn: orders.arn },
    ]);
    // The defaults are file-level consts of dashboard.ts, never statics: the const is read here, and the class declares
    // DEFAULT_PUBLISH_OPTIONS alone (`length`, `name` and `prototype` are every class's own).
    expect(def.AnalysisDefaults).toEqual(DEFAULT_ANALYSIS_DEFAULTS_JSON);
    expect(def.AnalysisDefaults).toEqual({
      DefaultNewSheetConfiguration: {
        InteractiveLayoutConfiguration: {
          Grid: {
            CanvasSizeOptions: {
              ScreenCanvasSizeOptions: { ResizeOption: 'FIXED', OptimizedViewPortWidth: '1920px' },
            },
          },
        },
        SheetContentType: 'INTERACTIVE',
      },
    });
    expect(
      Object.getOwnPropertyNames(Dashboard).filter(
        (k) => !['length', 'name', 'prototype'].includes(k),
      ),
    ).toEqual(['DEFAULT_PUBLISH_OPTIONS']);
    expect(def.Options).toEqual({ WeekStart: 'SUNDAY' });
    const content = (def.Sheets as Array<{ TextBoxes: Array<{ Content: string }> }>)[0].TextBoxes[0]
      .Content;
    expect(content).toBe(
      '<a href="https://us-east-1.quicksight.aws.amazon.com/sn/dashboards/Sales#s2">next</a> Example Co',
    );
    expect(d.selfUrl()).toBe('https://us-east-1.quicksight.aws.amazon.com/sn/dashboards/Sales');
    expect(d.datasets()).toEqual([orders]);
    expect(d.dependencies()).toEqual([orders]);
  });
  it('is constructible with its required props alone: a definition placeholder is bound by a dataSets declaration whose identifier defaults to the construct id', () => {
    const { app, orders } = fixture();
    const d = new Dashboard(app, 'Built', {
      resourceId: 'Built',
      name: 'Built',
      dataSets: [{ dataSet: orders }],
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [
          { identifier: 'Orders', dataSetArn: placeholder('Orders') },
        ],
      },
    });
    expect(d.declarations().map((x) => x.identifier)).toEqual(['Orders']);
    expect(d.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Orders', DataSetArn: orders.arn },
    ]);
    expect(d.datasets()).toEqual([orders]);
    expect(d.dependencies()).toEqual([orders]);
    // With no dataSets entry nothing binds the identifier: the placeholder is kept, whatever the app holds. The generated struct
    // requires the arn, so the absent-arn branch the case pins is reached through a cast.
    const bare = new Dashboard(app, 'Bare', {
      resourceId: 'Bare',
      name: 'Bare',
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [{ identifier: 'Orders' }] as never,
      },
    });
    expect(bare.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Orders', DataSetArn: '${cfq:dataset:Orders}' },
    ]);
    expect(bare.datasets()).toEqual([]);
  });
  it('leaves an unbound placeholder in toDefinition for CFQ-DATASET-004, refuses it in a request or a template, and binds it once a dataSets declaration names it', () => {
    const { app, source, table } = fixture();
    const late = new Dashboard(app, 'Late', {
      resourceId: 'Late',
      name: 'Late',
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [
          { identifier: 'Returns', dataSetArn: placeholder('Returns') },
        ],
      },
    });
    expect(late.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Returns', DataSetArn: '${cfq:dataset:Returns}' },
    ]);
    expect(late.datasets()).toEqual([]);
    expect(late.dependencies()).toEqual([]);
    expect(late.dataSetArn('Returns')).toBe('${cfq:dataset:Returns}');
    expect(() => late.toCliInput(CliOperation.CREATE)).toThrow(
      'Late: the create request still carries the dataset placeholder ${cfq:dataset:Returns}; "Returns" is not an identifier this resource binds to a DataSet in the app and no real ARN was given (rule CFQ-DATASET-004 reports it at synth)',
    );
    expect(() => late.toCloudFormation()).toThrow(
      'Late: the CloudFormation template still carries the dataset placeholder ${cfq:dataset:Returns}',
    );
    // A DataSet whose construct id is the identifier does not bind it by itself; the declaration does.
    const returns = new DataSet(app, 'Returns', {
      resourceId: 'Returns',
      name: 'Returns',
      dataSource: source,
      table,
    });
    expect(late.datasets()).toEqual([]);
    const bound = new Dashboard(app, 'Bound', {
      resourceId: 'Bound',
      name: 'Bound',
      dataSets: [{ identifier: 'Returns', dataSet: returns }],
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [
          { identifier: 'Returns', dataSetArn: placeholder('Returns') },
        ],
      },
    });
    expect(bound.datasets()).toEqual([returns]);
    expect(bound.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Returns', DataSetArn: returns.arn },
    ]);
    expect(bound.toCliInput(CliOperation.CREATE).Definition).toEqual(bound.toDefinition());
  });
  it('leaves a bound placeholder in the definition, the request and the template when the app has no account or region, still records the dependency, and refuses a hand-written arn for an in-app DataSet', () => {
    for (const appProps of [{}, { region: 'us-east-1' }, { awsAccountId: '123456789012' }]) {
      const { app, orders } = fixture(appProps as never);
      const resources = app.resources();
      const d = new Dashboard(app, 'Env', {
        resourceId: 'Env',
        name: 'Env',
        dataSets: [{ identifier: 'Orders', dataSet: orders }],
        definition: {
          sheets: [],
          dataSetIdentifierDeclarations: [
            { identifier: 'Orders', dataSetArn: placeholder('Orders') },
          ],
        },
      });
      expect(d.toDefinition().DataSetIdentifierDeclarations).toEqual([
        { Identifier: 'Orders', DataSetArn: '${cfq:dataset:Orders}' },
      ]);
      expect(d.dataSetArn('Orders')).toBe('${cfq:dataset:Orders}');
      expect(d.datasets()).toEqual([orders]);
      expect(d.dependencies()).toEqual([orders]);
      expect(
        d.toCliInput(CliOperation.CREATE).Definition.DataSetIdentifierDeclarations[0].DataSetArn,
      ).toBe('${cfq:dataset:Orders}');
      expect(
        d.toCloudFormation().properties.Definition.DataSetIdentifierDeclarations[0].DataSetArn,
      ).toBe('${cfq:dataset:Orders}');
      // A hand-written arn whose trailing dataset/<id> names an in-app DataSet is refused at construction, with or without an
      // identity; the remedy is `dataSet:`. The message names the construct path and the member. Under an INCOMPLETE identity
      // the trailing id alone decides, so a same-id arn in another account is refused here too: the app cannot know which
      // account it would land in.
      const own = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
      expect(
        () =>
          new Dashboard(app, 'Real', {
            resourceId: 'Real',
            name: 'Real',
            dataSets: [{ identifier: 'hand', dataSetArn: own }],
            definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          }),
      ).toThrow(InAppDataSetArnError);
      expect(
        () =>
          new Dashboard(app, 'Elsewhere', {
            resourceId: 'Elsewhere',
            name: 'Elsewhere',
            dataSets: [
              {
                identifier: 'hand',
                dataSetArn: 'arn:aws:quicksight:eu-west-1:other-acct:dataset/Orders',
              },
            ],
            definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          }),
      ).toThrow(InAppDataSetArnError);
      // Each refusal took its node out of the tree.
      expect(app.resources()).toEqual([...resources, d]);
      // A definition-carried real arn under an identifier a dataSets entry binds is not gathered into the base's array: the
      // entry is the binding, and the constructor judges the definition's text against it (a differing arn is the "conflicts
      // with dataSets" refusal; under an incomplete identity the binding renders as the placeholder, so the real arn differs
      // from it). The refusal is at construction, so the node is gone and no synth meets a plain error.
      const beforeCarried = app.resources();
      expect(
        () =>
          new Dashboard(app, 'Carried', {
            resourceId: 'Carried',
            name: 'Carried',
            dataSets: [{ identifier: 'Orders', dataSet: orders }],
            definition: {
              sheets: [],
              dataSetIdentifierDeclarations: [{ identifier: 'Orders', dataSetArn: own }],
            },
          }),
      ).toThrow(
        `Carried: dataSets "Orders" resolves to \${cfq:dataset:Orders} but the definition declares ${own}`,
      );
      expect(app.resources()).toEqual(beforeCarried);
    }
  });
  it('keeps a real ARN the definition declares and refuses one that conflicts with dataSets', () => {
    const { app, orders } = fixture();
    const ext = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    const d = new Dashboard(app, 'Mixed', {
      resourceId: 'Mixed',
      name: 'Mixed',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [{ identifier: 'x', dataSetArn: ext }],
      },
    });
    expect(d.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Orders', DataSetArn: orders.arn },
      { Identifier: 'x', DataSetArn: ext },
    ]);
    expect(d.dependencies()).toEqual([orders]);
    // Two statements of one binding that disagree are refused at construction, and the node leaves the tree.
    const beforeConflict = app.resources();
    expect(
      () =>
        new Dashboard(app, 'Conflict', {
          resourceId: 'Conflict',
          name: 'Conflict',
          dataSets: [{ identifier: 'Orders', dataSet: orders }],
          definition: {
            sheets: [],
            dataSetIdentifierDeclarations: [{ identifier: 'Orders', dataSetArn: ext }],
          },
        }),
    ).toThrow(
      `Conflict: dataSets "Orders" resolves to ${orders.arn} but the definition declares ${ext}`,
    );
    expect(app.resources()).toEqual(beforeConflict);
    // A repeated identifier is refused at construction, for the definition's own declarations too. One construction per id, and
    // the refusal removes the node, so the id is free again.
    let twice: unknown;
    try {
      new Dashboard(app, 'Twice', {
        resourceId: 'Twice',
        name: 'Twice',
        definition: {
          sheets: [],
          dataSetIdentifierDeclarations: [
            { identifier: 'Orders', dataSetArn: placeholder('Orders') },
            { identifier: 'Orders', dataSetArn: placeholder('Orders') },
          ],
        },
      });
    } catch (e) {
      twice = e;
    }
    expect(DuplicateDatasetIdentifierError.isDuplicateDatasetIdentifierError(twice)).toBe(true);
    expect((twice as Error).message).toBe('Twice: dataset identifier "Orders" is declared twice');
    // The same refusal when a dataSets entry names the repeated identifier: gatherDeclarations keeps its own seen-set over the
    // definition's entries, so the repeat is not skipped as "the entry's to bind" twice.
    let twiceNamed: unknown;
    try {
      new Dashboard(app, 'TwiceNamed', {
        resourceId: 'TwiceNamed',
        name: 'TwiceNamed',
        dataSets: [{ identifier: 'Orders', dataSet: orders }],
        definition: {
          sheets: [],
          dataSetIdentifierDeclarations: [
            { identifier: 'Orders', dataSetArn: placeholder('Orders') },
            { identifier: 'Orders', dataSetArn: placeholder('Orders') },
          ],
        },
      });
    } catch (e) {
      twiceNamed = e;
    }
    expect(DuplicateDatasetIdentifierError.isDuplicateDatasetIdentifierError(twiceNamed)).toBe(
      true,
    );
    expect((twiceNamed as Error).message).toBe(
      'TwiceNamed: dataset identifier "Orders" is declared twice',
    );
    expect(
      () =>
        new Dashboard(app, 'Wrong', {
          resourceId: 'Wrong',
          name: 'Wrong',
          definition: {
            sheets: [],
            dataSetIdentifierDeclarations: [
              { identifier: 'Orders', dataSetArn: placeholder('Returns') },
            ],
          },
        }),
    ).toThrow(
      'Wrong: the definition declares dataset "Orders" with the placeholder ${cfq:dataset:Returns}, which names a different identifier',
    );
    expect(app.resources()).toEqual(beforeConflict);
  });
  it('keeps a caller-supplied AnalysisDefaults and Options instead of the defaults, and fills only the one that is absent', () => {
    const { app, orders } = fixture();
    const custom = {
      defaultNewSheetConfiguration: { sheetContentType: SheetContentType.PAGINATED },
    };
    const both = new Dashboard(app, 'S', {
      resourceId: 'S',
      name: 'S',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [],
        analysisDefaults: custom,
        options: { weekStart: DayOfTheWeek.MONDAY },
      },
    });
    expect(both.toDefinition().Options).toEqual({ WeekStart: 'MONDAY' });
    expect(both.toDefinition().AnalysisDefaults).toEqual({
      DefaultNewSheetConfiguration: { SheetContentType: 'PAGINATED' },
    });
    // Each default fills only its own absence.
    const onlyOptions = new Dashboard(app, 'OnlyOptions', {
      resourceId: 'OnlyOptions',
      name: 'OnlyOptions',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [],
        options: { weekStart: DayOfTheWeek.MONDAY },
      },
    });
    expect(onlyOptions.toDefinition().AnalysisDefaults).toEqual(DEFAULT_ANALYSIS_DEFAULTS_JSON);
    const onlyDefaults = new Dashboard(app, 'OnlyDefaults', {
      resourceId: 'OnlyDefaults',
      name: 'OnlyDefaults',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [], analysisDefaults: custom },
    });
    expect(onlyDefaults.toDefinition().Options).toEqual({ WeekStart: 'SUNDAY' });
  });
  it('create input: Name, Definition, publish options, link sharing, ValidationStrategy STRICT, Permissions, Tags; update input drops the create-only members', () => {
    const { app, orders } = fixture();
    const reader = Permissions.namespacePrincipal(
      app.identity,
      'default',
      QuickSightActions.DASHBOARD_READER,
    );
    const analysis = 'arn:aws:quicksight:us-east-1:123456789012:analysis/Explore';
    const folder = 'arn:aws:quicksight:us-east-1:123456789012:folder/team';
    const customDefaults = {
      defaultNewSheetConfiguration: { sheetContentType: SheetContentType.PAGINATED },
    };
    const d = new Dashboard(app, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [],
        analysisDefaults: customDefaults,
      },
      permissions: [reader],
      linkSharingPermissions: [reader],
      tags: { team: 'bi' },
      versionDescription: 'v1',
      folderArns: [folder],
      linkEntities: [analysis],
    });
    const create = d.toCliInput(CliOperation.CREATE);
    expect(create).toMatchSnapshot();
    // The create-only members are set, so the update test below can tell absent from never given.
    expect(create.FolderArns).toEqual([folder]);
    expect(create.LinkEntities).toEqual([analysis]);
    const customJson = { DefaultNewSheetConfiguration: { SheetContentType: 'PAGINATED' } };
    expect(create.Definition.AnalysisDefaults).toEqual(customJson);
    expect(create.DashboardPublishOptions).toEqual({
      DataPointMenuLabelOption: { AvailabilityStatus: 'DISABLED' },
      DataStoriesSharingOption: { AvailabilityStatus: 'ENABLED' },
      ExportWithHiddenFieldsOption: { AvailabilityStatus: 'DISABLED' },
    });
    expect(create.ValidationStrategy).toEqual({ Mode: 'STRICT' });
    expect(create.LinkSharingConfiguration).toEqual({
      Permissions: [{ Principal: reader.principal, Actions: reader.actions }],
    });
    const update = d.toCliInput(CliOperation.UPDATE);
    for (const k of [
      'Permissions',
      'Tags',
      'LinkSharingConfiguration',
      'FolderArns',
      'LinkEntities',
    ]) {
      expect(update).not.toHaveProperty(k);
    }
    expect(update.VersionDescription).toBe('v1');
    // The shared members are the same on both operations; the custom analysis defaults ride along.
    expect(update.Definition).toEqual(create.Definition);
    expect(update.Definition.AnalysisDefaults).toEqual(customJson);
    expect(update.DashboardPublishOptions).toEqual(create.DashboardPublishOptions);
    // CloudFormation carries the create-only members too.
    const cfn = d.toCloudFormation().properties;
    expect(cfn.FolderArns).toEqual([folder]);
    expect(cfn.LinkEntities).toEqual([analysis]);
    expect(d.toPermissionsCliInput()).toEqual({
      AwsAccountId: '123456789012',
      DashboardId: 'Sales',
      GrantPermissions: [{ Principal: reader.principal, Actions: reader.actions }],
      GrantLinkPermissions: [{ Principal: reader.principal, Actions: reader.actions }],
    });
  });
  it('merges a caller-supplied publishOptions over the three library defaults one option at a time, and freezes the defaults', () => {
    const { app, orders } = fixture();
    const d = new Dashboard(app, 'Partial', {
      resourceId: 'Partial',
      name: 'Partial',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      publishOptions: {
        dataPointMenuLabelOption: { availabilityStatus: DashboardBehavior.ENABLED },
        adHocFilteringOption: { availabilityStatus: DashboardBehavior.DISABLED },
      },
    });
    // The caller's two options win; the two defaults the caller did not name stay, so a partial prop does not drop them.
    const expected = {
      AdHocFilteringOption: { AvailabilityStatus: 'DISABLED' },
      DataPointMenuLabelOption: { AvailabilityStatus: 'ENABLED' },
      DataStoriesSharingOption: { AvailabilityStatus: 'ENABLED' },
      ExportWithHiddenFieldsOption: { AvailabilityStatus: 'DISABLED' },
    };
    expect(d.toCliInput(CliOperation.CREATE).DashboardPublishOptions).toEqual(expected);
    expect(d.toCliInput(CliOperation.UPDATE).DashboardPublishOptions).toEqual(expected);
    expect(d.toCloudFormation().properties.DashboardPublishOptions).toEqual(expected);
    // A caller who locks the dashboard down names what they want: passing `publishOptions` keeps the defaults of the options not
    // named (DataStoriesSharingOption stays ENABLED), and the public, frozen defaults can be spread into a larger struct to
    // override one of them.
    const lockedDown = new Dashboard(app, 'Locked', {
      resourceId: 'Locked',
      name: 'Locked',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      publishOptions: {
        ...Dashboard.DEFAULT_PUBLISH_OPTIONS,
        dataStoriesSharingOption: { availabilityStatus: DashboardBehavior.DISABLED },
      },
    });
    expect(
      lockedDown.toCliInput(CliOperation.CREATE).DashboardPublishOptions.DataStoriesSharingOption,
    ).toEqual({ AvailabilityStatus: 'DISABLED' });
    // The shared defaults were not written through by the merge. They are plain objects, not frozen: the jsii kernel stamps an
    // object id on each struct value it returns to a consumer, and it cannot stamp a frozen one.
    expect(Dashboard.DEFAULT_PUBLISH_OPTIONS.dataPointMenuLabelOption).toEqual({
      availabilityStatus: DashboardBehavior.DISABLED,
    });
    expect(Object.isFrozen(Dashboard.DEFAULT_PUBLISH_OPTIONS)).toBe(false);
    expect(Object.isFrozen(Dashboard.DEFAULT_PUBLISH_OPTIONS.dataPointMenuLabelOption)).toBe(false);
    expect(Object.isFrozen(Dashboard.DEFAULT_PUBLISH_OPTIONS.dataStoriesSharingOption)).toBe(false);
    expect(Object.isFrozen(Dashboard.DEFAULT_PUBLISH_OPTIONS.exportWithHiddenFieldsOption)).toBe(
      false,
    );
  });
  it('renders the publish defaults from a private copy: changing the public DEFAULT_PUBLISH_OPTIONS changes no rendering, built before or after', () => {
    const { app, orders } = fixture();
    const make = (id: string) =>
      new Dashboard(app, id, {
        resourceId: id,
        name: id,
        dataSets: [{ identifier: 'Orders', dataSet: orders }],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      });
    const before = make('Before');
    const rendered = (d: Dashboard) =>
      JSON.stringify([d.toCliInput(CliOperation.CREATE), d.toCloudFormation()]);
    const expected = rendered(before);
    const defaults = Dashboard.DEFAULT_PUBLISH_OPTIONS;
    const editable = defaults as unknown as Record<string, unknown>;
    const original = JSON.stringify(defaults);
    try {
      Object.assign(defaults.dataStoriesSharingOption!, {
        availabilityStatus: DashboardBehavior.DISABLED,
      });
      editable.dataPointMenuLabelOption = undefined;
      expect(rendered(before)).toBe(expected);
      expect(rendered(make('After')).replace(/After/g, 'Before')).toBe(expected);
      expect(before.toCliInput(CliOperation.CREATE).DashboardPublishOptions).toEqual({
        DataPointMenuLabelOption: { AvailabilityStatus: 'DISABLED' },
        DataStoriesSharingOption: { AvailabilityStatus: 'ENABLED' },
        ExportWithHiddenFieldsOption: { AvailabilityStatus: 'DISABLED' },
      });
    } finally {
      // Put the public view back, so no other row reads an edited default.
      editable.dataStoriesSharingOption = { availabilityStatus: DashboardBehavior.ENABLED };
      editable.dataPointMenuLabelOption = { availabilityStatus: DashboardBehavior.DISABLED };
      expect(JSON.stringify(defaults)).toBe(original);
    }
  });
  it('CloudFormation properties carry LinkSharingConfiguration and the same Definition', () => {
    const { app, orders } = fixture();
    const d = new Dashboard(app, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    const cfn = d.toCloudFormation();
    expect(cfn.cfnType).toBe('AWS::QuickSight::Dashboard');
    expect(cfn.properties.Definition).toEqual(d.toDefinition());
    expect(cfn.properties.DashboardId).toBe('Sales');
  });
  it('uses a dataSetArn string and the region token when the app has no region', () => {
    const { app } = fixture({} as never);
    const d = new Dashboard(app, 'Sales', {
      resourceId: 'Sales',
      name: 'Sales',
      dataSets: [
        { identifier: 'ext', dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x' },
      ],
      definition: { sheets: [sheet('s1')], dataSetIdentifierDeclarations: [] },
    });
    expect(d.dependencies()).toEqual([]);
    expect(JSON.stringify(d.toDefinition())).toContain(
      'https://{{region}}.quicksight.aws.amazon.com/sn/dashboards/Sales',
    );
    expect(JSON.stringify(d.toDefinition())).toContain('${brand}');
  });
  it('accepts an identifier that differs from the DataSet resourceId and defaults a missing one to the construct id; refuses a declaration with neither or both references, a dataSetArn with no identifier, duplicate identifiers in dataSets, and a dataset from another app', () => {
    const { app, orders } = fixture();
    // The identifier is the declaration's. `orders_v2` binds to orders.resourceId ('Orders') in the manifest map; the definition
    // says `orders_v2`.
    const aliased = new Dashboard(app, 'A', {
      resourceId: 'A',
      name: 'A',
      dataSets: [{ identifier: 'orders_v2', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    expect(aliased.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'orders_v2', DataSetArn: orders.arn },
    ]);
    expect(aliased.dataSetArn('orders_v2')).toBe(orders.arn);
    expect(aliased.datasets()).toEqual([orders]);
    const defaulted = new Dashboard(app, 'Dflt', {
      resourceId: 'Dflt',
      name: 'Dflt',
      dataSets: [{ dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    expect(defaulted.declarations()).toEqual([{ identifier: 'Orders', dataSet: orders }]);
    const kept = app.resources();
    expect(
      () =>
        new Dashboard(app, 'B', {
          resourceId: 'B',
          name: 'B',
          dataSets: [{ identifier: 'o' }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow('B: dataSets[0] "o": exactly one of dataSet or dataSetArn is required');
    expect(
      () =>
        new Dashboard(app, 'E', {
          resourceId: 'E',
          name: 'E',
          dataSets: [{ dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x' }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow(
      'E: dataSets[0]: identifier is required with dataSetArn (there is no construct to default it from)',
    );
    // One construction per id; the class and the message are read from one catch.
    let dup: unknown;
    try {
      new Dashboard(app, 'C', {
        resourceId: 'C',
        name: 'C',
        dataSets: [
          { identifier: 'Orders', dataSet: orders },
          { identifier: 'Orders', dataSet: orders },
        ],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      });
    } catch (e) {
      dup = e;
    }
    expect(DuplicateDatasetIdentifierError.isDuplicateDatasetIdentifierError(dup)).toBe(true);
    expect((dup as Error).message).toBe('C: dataset identifier "Orders" is declared twice');
    // A dataset of another QuickSightApp is refused AT CONSTRUCTION with the base's one full text, a plain Error (the
    // constructor ends with _assertSameAppOrRefuse()), not at a later dependencies() call.
    const other = fixture();
    expect(
      () =>
        new Dashboard(app, 'D', {
          resourceId: 'D',
          name: 'D',
          dataSets: [{ identifier: 'Orders', dataSet: other.orders }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow('D: depends on Orders, which belongs to a different QuickSightApp');
    // Every refusal above took its node out of the tree.
    expect(app.resources()).toEqual(kept);
  });
  it('refuses a binding to a data set of another app with the foreign-app text even when the definition declares a real arn for it, and still refuses a same-app conflict with the declaration text', () => {
    const { app, orders } = fixture();
    const kept = app.resources();
    // The same account in another region: the other app's DataSet renders an arn that differs from the one the definition declares.
    const other = fixture({ awsAccountId: '123456789012', region: 'eu-west-1' });
    const ownArn = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
    const declaring =
      (id: string, dataSet: DataSet, declared = ownArn) =>
      () =>
        new Dashboard(app, id, {
          resourceId: id,
          name: id,
          dataSets: [{ identifier: 'Orders', dataSet }],
          definition: {
            sheets: [],
            dataSetIdentifierDeclarations: [{ identifier: 'Orders', dataSetArn: declared }],
          },
        });
    expect(declaring('Foreign', other.orders)).toThrow(
      'Foreign: depends on Orders, which belongs to a different QuickSightApp',
    );
    // A DataSet whose tree root is no QuickSightApp: its arn getter has a text of its own, which must not be what is thrown.
    const stray = new Construct(undefined as never, '');
    const strayOrders = new DataSet(stray, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSourceArn: 'arn:aws:quicksight:us-east-1:123456789012:datasource/Warehouse',
      table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    expect(declaring('Stray', strayOrders)).toThrow(
      'Stray: depends on Orders, which belongs to a different QuickSightApp',
    );
    expect(app.node.tryFindChild('Foreign')).toBeUndefined();
    expect(app.node.tryFindChild('Stray')).toBeUndefined();
    expect(app.resources()).toEqual(kept);
    // A DataSet of this app whose arn differs from the declared one is still the declaration's conflict.
    const external = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    expect(declaring('Conflict', orders, external)).toThrow(
      `Conflict: dataSets "Orders" resolves to ${orders.arn} but the definition declares ${external}`,
    );
    expect(app.resources()).toEqual(kept);
  });
  it('refuses by name a dataSets entry that is null, a dataSet that is no resource, a dataSetArn that is no string, and a definition declaration of the same shapes, and leaves no node', () => {
    const { app, orders } = fixture();
    const kept = app.resources();
    const entry = (id: string, dataSets: unknown[]) => () =>
      new Dashboard(app, id, {
        resourceId: id,
        name: id,
        dataSets: dataSets as never,
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      });
    expect(entry('NullEntry', [null])).toThrow(
      'NullEntry: dataSets[0]: an entry must be an object with exactly one of dataSet or dataSetArn',
    );
    expect(entry('NullArn', [{ identifier: 'x', dataSetArn: null }])).toThrow(
      'NullArn: dataSets[0] "x": dataSetArn must be a string',
    );
    expect(entry('NumArn', [{ identifier: 'x', dataSetArn: 7 }])).toThrow(
      'NumArn: dataSets[0] "x": dataSetArn must be a string',
    );
    expect(entry('PlainObject', [{ dataSet: {} }])).toThrow(
      'PlainObject: dataSets[0]: dataSet must be a DataSet construct',
    );
    expect(entry('NullSet', [{ identifier: 'x', dataSet: null }])).toThrow(
      'NullSet: dataSets[0] "x": dataSet must be a DataSet construct',
    );
    // A good entry beside a bad one: the bad one is judged, the node leaves the tree.
    expect(
      entry('Beside', [
        { identifier: 'Orders', dataSet: orders },
        { identifier: 'y', dataSetArn: null },
      ]),
    ).toThrow('Beside: dataSets[1] "y": dataSetArn must be a string');
    for (const id of ['NullEntry', 'NullArn', 'NumArn', 'PlainObject', 'NullSet', 'Beside']) {
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    expect(app.resources()).toEqual(kept);
    // The definition's own declarations are judged before the node exists, by name and with no node left.
    const declared = (id: string, declarations: unknown[]) => () =>
      new Dashboard(app, id, {
        resourceId: id,
        name: id,
        definition: { sheets: [], dataSetIdentifierDeclarations: declarations } as never,
      });
    expect(declared('DeclNullArn', [{ identifier: 'x', dataSetArn: null }])).toThrow(
      'DeclNullArn: the definition declares dataset "x" with a dataSetArn that is not a string',
    );
    expect(declared('DeclNull', [null])).toThrow(
      'DeclNull: a dataSetIdentifierDeclaration in the definition must be an object',
    );
    expect(app.resources()).toEqual(kept);
  });
  it('refuses a definition that still carries the self URL token after the substitution, which a resource with no console URL cannot write (a package class is stopped at construction first, so only a subclass that skips those checks reaches it)', () => {
    const { app } = fixture();
    // A subclass that skips the Analysis checks: a DefinitionResource with no console URL and the token in its definition.
    class Linked extends Probe {
      protected _rawDefinition(): { [key: string]: unknown } {
        return { sheets: [{ sheetId: 's', name: '<a href="${dashboard_self_url}">next</a>' }] };
      }
    }
    const linked = new Linked(app, 'Linked', { resourceId: 'Linked', name: 'Linked' }, []);
    expect(() => linked.toDefinition()).toThrow(
      'Linked: the rendered definition still carries ${dashboard_self_url}, which this resource cannot substitute',
    );
    // A node that only reads a definition is not removed by a failed render.
    expect(app.node.tryFindChild('Linked')).toBeDefined();
  });
  it('refuses a bound dataSet that is a resource of another type, naming it, and leaves no node', () => {
    const { app, orders } = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    const schedule = new RefreshSchedule(app, 'Daily', {
      resourceId: 'Daily',
      dataSet: orders,
      refreshType: 'FULL_REFRESH',
      interval: 'DAILY',
      timeOfTheDay: '14:00',
    });
    for (const [id, dataSet] of [
      ['ThemeSet', theme],
      ['ScheduleSet', schedule],
    ] as const) {
      expect(
        () =>
          new Dashboard(app, id, {
            resourceId: id,
            name: id,
            dataSets: [{ identifier: 'x', dataSet: dataSet as never }],
            definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          }),
      ).toThrow(`${id}: dataSets[0] "x": dataSet must be a DataSet construct`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });
  it('judges a linkEntities entry that carries the app placeholders or a token by its analysis tail, and a plain one by the full pattern', () => {
    const bare = new QuickSightApp({});
    const explore = new Analysis(bare, 'Explore', {
      resourceId: 'Explore',
      name: 'Explore',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    expect(explore.arn).toBe('arn:aws:quicksight:{{region}}:{{account}}:analysis/Explore');
    const tokenArn =
      'arn:${Token[AWS.Partition.7]}:quicksight:${Token[AWS.Region.4]}:${Token[AWS.AccountId.2]}:analysis/Explore';
    const make = (id: string, linkEntities: string[]) => () =>
      new Dashboard(bare, id, {
        resourceId: id,
        name: id,
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        linkEntities,
      });
    // The library's own arn under an app with no identity, and a formatArn token arn, are admitted and written as given.
    expect(make('Own', [explore.arn])().toCliInput(CliOperation.CREATE).LinkEntities).toEqual([
      explore.arn,
    ]);
    expect(make('Token', [tokenArn])().toCliInput(CliOperation.CREATE).LinkEntities).toEqual([
      tokenArn,
    ]);
    // A token beside literal text in the id (a CfnParameter prefix) and a dynamic reference in the account slot are slots like
    // any other.
    const prefixed =
      'arn:aws:quicksight:${Token[AWS.Region.4]}:${Token[AWS.AccountId.2]}:analysis/${Token[P.9]}-explore';
    const referenced = 'arn:aws:quicksight:us-east-1:{{resolve:ssm:/acct}}:analysis/Explore';
    for (const [id, accepted] of [
      ['Prefixed', prefixed],
      ['Referenced', referenced],
    ]) {
      expect(make(id, [accepted])().toCliInput(CliOperation.CREATE).LinkEntities).toEqual([
        accepted,
      ]);
    }
    // A placeholder or token arn is still an analysis arn: a dashboard arn, a missing id and a nested id are refused.
    for (const [id, bad] of [
      ['PlaceholderDashboard', 'arn:aws:quicksight:{{region}}:{{account}}:dashboard/d1'],
      ['PlaceholderNoId', 'arn:aws:quicksight:{{region}}:{{account}}:analysis/'],
      ['PlaceholderNested', 'arn:aws:quicksight:{{region}}:{{account}}:analysis/a/b'],
      // A plain entry is held to the same shape and the end of the id: a nested id and trailing text were written as given.
      ['PlainNested', 'arn:aws:quicksight:us-east-1:123456789012:analysis/a/b'],
      ['PlainTrailing', 'arn:aws:quicksight:us-east-1:123456789012:analysis/a1 junk'],
      ['PlainOtherService', 'arn:aws:s3:us-east-1:123456789012:analysis/a'],
      ['TokenDashboard', 'arn:${Token[AWS.Partition.7]}:quicksight:us-east-1:1:dashboard/d1'],
      // The one opaque-value rule: a value that carries `{{` or `${` and is neither one whole token nor one whole dynamic
      // reference must be a QuickSight arn of this kind, so a stray brace text, a URL with a token in it and another service's
      // arn that merely ends in `:analysis/<id>` are refused.
      ['StrayBrace', '{{oops}}:analysis/a'],
      ['StrayUrl', 'https://${host}/q:analysis/a'],
      ['StrayService', 'arn:aws:s3:{{region}}:{{account}}:analysis/x'],
    ]) {
      expect(make(id, [bad])).toThrow(`${id}: linkEntities[0] must be an analysis arn`);
      expect(bare.node.tryFindChild(id)).toBeUndefined();
    }
    // One whole token and one whole dynamic reference are opaque and pass untouched.
    for (const [id, opaque] of [
      ['WholeToken', '${Token[TOKEN.1234]}'],
      ['WholeReference', '{{resolve:ssm:/qs/analysis/main}}'],
    ]) {
      expect(make(id, [opaque])().toCliInput(CliOperation.CREATE).LinkEntities).toEqual([opaque]);
    }
  });
  it('refuses a self URL token in the arn of a declaration the dashboard writes itself, and skips the declarations in the substitution as a guard', () => {
    const { app, orders } = fixture();
    const arn = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    expect(
      () =>
        new Dashboard(app, 'SelfArn', {
          resourceId: 'SelfArn',
          name: 'SelfArn',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          dataSets: [{ identifier: 'ext', dataSetArn: `${arn}/\${dashboard_self_url}` }],
        }),
    ).toThrow(
      'SelfArn: the dataset arn of declaration ext carries ${dashboard_self_url}, which is never substituted in an arn; write the arn out',
    );
    expect(app.node.tryFindChild('SelfArn')).toBeUndefined();
    // The guard: a subclass in another language cannot call the construction-time refusal. Without the skip, a placeholder key
    // inside a declaration arn would be rewritten silently.
    class Lax extends Dashboard {
      protected _refuseUnreachablePlaceholders(): void {
        // skipped on purpose
      }
    }
    const lax = new Lax(app, 'Lax', {
      resourceId: 'Lax',
      name: 'Lax',
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      dataSets: [
        { identifier: 'Orders', dataSet: orders },
        { identifier: 'ext', dataSetArn: `${arn}/\${ext}` },
      ],
      placeholders: { '${ext}': 'REPLACED' },
    });
    expect(lax.toDefinition().DataSetIdentifierDeclarations[1].DataSetArn).toBe(`${arn}/\${ext}`);
  });
  it('renders what it checked: a props object, a definition, publish options, placeholders or an array changed after construction changes nothing', () => {
    const { app, orders } = fixture();
    const folders = ['arn:aws:quicksight:us-east-1:123456789012:folder/a'];
    const links = ['arn:aws:quicksight:us-east-1:123456789012:analysis/a1'];
    const definition = {
      sheets: [{ sheetId: 's1', name: '${tag} sheet' }] as unknown[],
      dataSetIdentifierDeclarations: [] as unknown[],
    };
    const publishOptions = {
      dataStoriesSharingOption: { availabilityStatus: DashboardBehavior.DISABLED },
    };
    const placeholders: { [key: string]: string } = { '${tag}': 'v1' };
    const props = {
      resourceId: 'Live',
      name: 'Live',
      definition: definition as never,
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      folderArns: folders,
      linkEntities: links,
      versionDescription: 'v1',
      publishOptions: publishOptions as never,
      placeholders,
    };
    const live = new Dashboard(app, 'Live', props);
    const rendered = (d: Dashboard) =>
      JSON.stringify([
        d.toCliInput(CliOperation.CREATE),
        d.toCliInput(CliOperation.UPDATE),
        d.toCloudFormation(),
      ]);
    const before = rendered(live);
    folders.push('not an arn');
    links.push('not an arn');
    (props as { versionDescription: string }).versionDescription = 'v'.repeat(900);
    // A sheet and a declaration added after the construction checks ran reach neither the output nor the checks.
    definition.sheets.push({ sheetId: 'late', name: 'late' });
    definition.dataSetIdentifierDeclarations.push({
      identifier: 'Late',
      dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/late',
    });
    publishOptions.dataStoriesSharingOption.availabilityStatus = DashboardBehavior.ENABLED;
    (publishOptions as { [key: string]: unknown }).exportWithHiddenFieldsOption = {
      availabilityStatus: DashboardBehavior.ENABLED,
    };
    placeholders['${tag}'] = 'v2';
    placeholders['${late}'] = 'x';
    expect(rendered(live)).toBe(before);
    expect(JSON.stringify(live.toCloudFormation())).toContain('"v1"');
    expect(live.toDefinition().Sheets.map((s: { Name: string }) => s.Name)).toEqual(['v1 sheet']);
    expect(live.declarations().map((d) => d.identifier)).toEqual(['Orders']);
    const analysisFolders = ['arn:aws:quicksight:us-east-1:123456789012:folder/a'];
    const analysisDefinition = {
      sheets: [] as unknown[],
      dataSetIdentifierDeclarations: [] as unknown[],
    };
    const explore = new Analysis(app, 'Explore', {
      resourceId: 'Explore',
      name: 'Explore',
      definition: analysisDefinition as never,
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      folderArns: analysisFolders,
    });
    const analysisBefore = rendered(explore as never);
    analysisFolders.push('not an arn');
    analysisDefinition.sheets.push({ sheetId: 'late', name: 'late' });
    analysisDefinition.dataSetIdentifierDeclarations.push({
      identifier: 'Late',
      dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/late',
    });
    expect(rendered(explore as never)).toBe(analysisBefore);
  });
  it('refuses at construction an identifier outside ^[A-Za-z0-9._-]{1,128}$ and a dataSetArn that names an in-app DataSet', () => {
    const { app, source, table, orders } = fixture();
    expect(
      () =>
        new Dashboard(app, 'Colon', {
          resourceId: 'Colon',
          name: 'Colon',
          dataSets: [{ identifier: 'orders:v2', dataSet: orders }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow(InvalidDatasetIdentifierError);
    expect(
      () =>
        new Dashboard(app, 'Long', {
          resourceId: 'Long',
          name: 'Long',
          dataSets: [{ identifier: 'a'.repeat(129), dataSet: orders }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow(InvalidDatasetIdentifierError);
    // A construct id outside the set does not default to an identifier: the author passes one.
    const odd = new DataSet(app, 'Odd}Id', {
      resourceId: 'Odd',
      name: 'Odd',
      dataSource: source,
      table,
    });
    expect(
      () =>
        new Dashboard(app, 'Dflt2', {
          resourceId: 'Dflt2',
          name: 'Dflt2',
          dataSets: [{ dataSet: odd }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow(
      'Dflt2: dataset identifier "Odd}Id" must match ^[A-Za-z0-9._-]{1,128}$ (a construct id outside that set needs an explicit identifier)',
    );
    expect(
      new Dashboard(app, 'Ok', {
        resourceId: 'Ok',
        name: 'Ok',
        dataSets: [{ identifier: 'odd', dataSet: odd }],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      }).declarations(),
    ).toEqual([{ identifier: 'odd', dataSet: odd }]);
    // The definition's own declarations get the same rule.
    expect(
      () =>
        new Dashboard(app, 'DefColon', {
          resourceId: 'DefColon',
          name: 'DefColon',
          definition: {
            sheets: [],
            dataSetIdentifierDeclarations: [{ identifier: 'a:b', dataSetArn: placeholder('a:b') }],
          },
        }),
    ).toThrow(InvalidDatasetIdentifierError);
    expect(app.node.tryFindChild('Colon')).toBeUndefined();
    expect(app.node.tryFindChild('DefColon')).toBeUndefined();
    // Under the match rule the arn's trailing dataset/<id> equals orders.resourceId AND, the fixture's identity being complete,
    // its account and region are the app's.
    const before = app.resources();
    let caught: unknown;
    try {
      new Dashboard(app, 'Hand', {
        resourceId: 'Hand',
        name: 'Hand',
        dataSets: [
          {
            identifier: 'ext',
            dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders',
          },
        ],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      });
    } catch (e) {
      caught = e;
    }
    expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
    // The message names the construct path and the member path, then the fixed remedy; constructPath is a field too.
    expect(caught as InAppDataSetArnError).toMatchObject({
      name: 'InAppDataSetArnError',
      message: 'Hand dataSets[ext].dataSetArn: use `dataSet:` for an in-app DataSet',
      identifier: 'ext',
      resourceId: 'Orders',
      constructPath: 'Hand',
    });
    expect(app.resources()).toEqual(before);
    // The same id in another account or region is an external dataset under a complete identity and is used as given.
    const sameIdElsewhere = 'arn:aws:quicksight:us-east-1:other-acct:dataset/Orders';
    expect(
      new Dashboard(app, 'Elsewhere', {
        resourceId: 'Elsewhere',
        name: 'Elsewhere',
        dataSets: [{ identifier: 'ext', dataSetArn: sameIdElsewhere }],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      }).declarations(),
    ).toEqual([{ identifier: 'ext', dataSetArn: sameIdElsewhere }]);
    expect(
      new Dashboard(app, 'OtherRegion', {
        resourceId: 'OtherRegion',
        name: 'OtherRegion',
        dataSets: [
          {
            identifier: 'ext',
            dataSetArn: 'arn:aws:quicksight:eu-west-1:123456789012:dataset/Orders',
          },
        ],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      }).declarations(),
    ).toHaveLength(1);
    // A declaration the DEFINITION carries and no props entry names gets the same check with the member path that names where
    // the arn is written, `definition.DataSetIdentifierDeclarations[<identifier>].DataSetArn`.
    const beforeCarried = app.resources();
    let carried: unknown;
    try {
      new Dashboard(app, 'Carried2', {
        resourceId: 'Carried2',
        name: 'Carried2',
        definition: {
          sheets: [],
          dataSetIdentifierDeclarations: [
            {
              identifier: 'hand',
              dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders',
            },
          ],
        },
      });
    } catch (e) {
      carried = e;
    }
    expect(InAppDataSetArnError.isInAppDataSetArnError(carried)).toBe(true);
    expect(carried as InAppDataSetArnError).toMatchObject({
      message:
        'Carried2 definition.DataSetIdentifierDeclarations[hand].DataSetArn: use `dataSet:` for an in-app DataSet',
      identifier: 'hand',
      resourceId: 'Orders',
      constructPath: 'Carried2',
    });
    expect(app.resources()).toEqual(beforeCarried);
    // An external arn under any identifier is used as given.
    const ext = 'arn:aws:quicksight:us-east-1:other-acct:dataset/x';
    expect(
      new Dashboard(app, 'Ext', {
        resourceId: 'Ext',
        name: 'Ext',
        dataSets: [{ identifier: 'ext', dataSetArn: ext }],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      }).declarations(),
    ).toEqual([{ identifier: 'ext', dataSetArn: ext }]);
  });
  it('exposes dataset schemas to the rule engine keyed by the declaration identifiers, and leaves out every identifier whose schema is unknown, a dataSetArn binding and a bound DataSet whose schema is unreadable among them, while the known set still names them', () => {
    const { app, source, orders } = fixture();
    const known = (r: object): unknown =>
      (r as unknown as { _knownDatasetIdentifiers(): unknown })._knownDatasetIdentifiers();
    const schemas = (r: object): unknown =>
      (r as unknown as { datasetSchemasForRules(): unknown }).datasetSchemasForRules();
    const d = new Dashboard(app, 'S', {
      resourceId: 'S',
      name: 'S',
      dataSets: [
        { identifier: 'orders_v2', dataSet: orders },
        { identifier: 'x', dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x' },
      ],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    // An external dataSetArn binding is UNKNOWN, so it is LEFT OUT (an empty array would read as "a dataset with no columns" and
    // make CFQ-DATASET-002 flag every column reference), yet it is a known identifier, so CFQ-DATASET-004 does not flag its
    // placeholder.
    expect(schemas(d)).toEqual({ orders_v2: [{ name: 'amount', qsType: 'DECIMAL' }] });
    expect(known(d)).toEqual(['orders_v2', 'x']);
    // An unbound placeholder declaration is not a key and not a known identifier, which is what CFQ-DATASET-004 reads as unbound.
    const u = new Dashboard(app, 'U', {
      resourceId: 'U',
      name: 'U',
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [
          { identifier: 'Returns', dataSetArn: placeholder('Returns') },
        ],
      },
    });
    expect(schemas(u)).toEqual({});
    expect(known(u)).toEqual([]);
    // A bound DataSet whose schemaForRules() is undefined (its columns cannot be read) is LEFT OUT of the map, never written as
    // []: the column rules read the absence as unknown and emit nothing for `dark`, while CFQ-DATASET-004, whose known set at
    // synth is the bound declarations, still knows the identifier. The unknown schema is given through the one read the map
    // makes, on an ordinary dataset, so this row does not move when DataSet learns to read another raw table member.
    const dark = new DataSet(app, 'Dark', {
      resourceId: 'Dark',
      name: 'Dark',
      dataSource: source,
      table: { name: 'q', columns: [{ name: 'n', qsType: QsType.INTEGER }] },
    });
    const unknown = jest.spyOn(dark, 'schemaForRules').mockReturnValue(undefined);
    try {
      const mixed = new Dashboard(app, 'Mixed2', {
        resourceId: 'Mixed2',
        name: 'Mixed2',
        dataSets: [
          { identifier: 'orders_v2', dataSet: orders },
          { identifier: 'dark', dataSet: dark },
        ],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      });
      expect(schemas(mixed)).toEqual({ orders_v2: [{ name: 'amount', qsType: 'DECIMAL' }] });
      expect(mixed.declarations().map((x) => x.identifier)).toEqual(['orders_v2', 'dark']);
      expect(known(mixed)).toEqual(['orders_v2', 'dark']);
      expect(unknown).toHaveBeenCalled();
    } finally {
      unknown.mockRestore();
    }
    // The map holds no prototype: an identifier of `__proto__` passes the identifier rule and keeps its schema.
    const proto = new Dashboard(app, 'Proto', {
      resourceId: 'Proto',
      name: 'Proto',
      dataSets: [{ identifier: '__proto__', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    expect(Object.keys(schemas(proto) as object)).toEqual(['__proto__']);
  });
  it('references a Theme construct as ThemeArn and as a dependency, and refuses both a theme and a themeArn and a theme of another app', () => {
    const { app, orders } = fixture();
    const theme = new Theme(app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    const d = new Dashboard(app, 'Themed', {
      resourceId: 'Themed',
      name: 'Themed',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      theme,
    });
    expect(d.toCliInput(CliOperation.CREATE).ThemeArn).toBe(theme.arn);
    expect(d.dependencies()).toEqual([orders, theme]);
    const kept = app.resources();
    expect(
      () =>
        new Dashboard(app, 'Both', {
          resourceId: 'Both',
          name: 'Both',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          theme,
          themeArn: theme.arn,
        }),
    ).toThrow('Both: at most one of theme or themeArn');
    const other = fixture();
    const foreign = new Theme(other.app, 'Brand', { resourceId: 'Brand', name: 'Brand' });
    expect(
      () =>
        new Dashboard(app, 'Foreign', {
          resourceId: 'Foreign',
          name: 'Foreign',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          theme: foreign,
        }),
    ).toThrow('Foreign: depends on Brand, which belongs to a different QuickSightApp');
    expect(app.resources()).toEqual(kept);
  });
  it('substitutes placeholders inside string values only, in one pass: member names, a declaration arn and earlier output are never rewritten', () => {
    const { app, orders } = fixture();
    const text = (tag: string) => ({
      sheetId: 's1',
      name: `${tag} sheet`,
      textBoxes: [{ sheetTextBoxId: 't', content: `line\nnext ${tag} \${n}` }],
    });
    const d = new Dashboard(app, 'Subst', {
      resourceId: 'Subst',
      name: 'Subst',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [text('${Id}')], dataSetIdentifierDeclarations: [] },
      placeholders: { '${Id}': 'x', '${n}': 'N' },
    });
    const def = d.toDefinition();
    // The values are rewritten (a newline in a value stays a newline); the member names the keys spell are not.
    expect(def.Sheets[0].Name).toBe('x sheet');
    expect(def.Sheets[0].TextBoxes[0].Content).toBe('line\nnext x N');
    expect(def.Sheets[0].SheetId).toBe('s1');
    expect(def.Sheets[0].TextBoxes[0].SheetTextBoxId).toBe('t');
    expect(def.DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'Orders', DataSetArn: orders.arn },
    ]);
    // A replacement is literal text: no `$` pattern of String.replace is read in it.
    const literal = new Dashboard(app, 'Literal', {
      resourceId: 'Literal',
      name: 'Literal',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [text('${a}')], dataSetIdentifierDeclarations: [] },
      placeholders: { '${a}': "$& $1 $$ $' $`", '${n}': '' },
    });
    expect(literal.toDefinition().Sheets[0].Name).toBe("$& $1 $$ $' $` sheet");
    // A replacement that holds a quote, a backslash and a newline reaches the value unchanged: the text is replaced inside the
    // parsed tree, not inside serialized JSON, where these three would break the parse or be escaped twice.
    const awkward = 'say "hi" \\ done\nnext';
    const quoted = new Dashboard(app, 'Quoted', {
      resourceId: 'Quoted',
      name: 'Quoted',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [text('${q}')], dataSetIdentifierDeclarations: [] },
      placeholders: { '${q}': awkward, '${n}': '' },
    });
    expect(quoted.toDefinition().Sheets[0].Name).toBe(`${awkward} sheet`);
    expect(quoted.toDefinition().Sheets[0].TextBoxes[0].Content).toBe(`line\nnext ${awkward} `);
    // Output is never substituted again, whichever order the keys are written in.
    const chained = (placeholders: { [key: string]: string }, id: string) =>
      new Dashboard(app, id, {
        resourceId: id,
        name: id,
        dataSets: [{ identifier: 'Orders', dataSet: orders }],
        definition: { sheets: [text('${a} ${b}')], dataSetIdentifierDeclarations: [] },
        placeholders,
      }).toDefinition().Sheets[0].Name;
    expect(chained({ '${a}': 'see ${b}', '${b}': 'x', '${n}': '' }, 'ChainAB')).toBe(
      'see ${b} x sheet',
    );
    expect(chained({ '${b}': 'x', '${a}': 'see ${b}', '${n}': '' }, 'ChainBA')).toBe(
      'see ${b} x sheet',
    );
    // The self URL is expanded inside a placeholder value before the one pass, so a value that carries the token reaches the
    // output as the console URL: the URL is computed by the library and holds no token, so nothing chains.
    const selfLink = new Dashboard(app, 'SelfLink', {
      resourceId: 'SelfLink',
      name: 'SelfLink',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [text('${go}')], dataSetIdentifierDeclarations: [] },
      placeholders: { '${go}': 'to ${dashboard_self_url} and ${dashboard_self_url}', '${n}': '' },
    });
    const selfUrl = selfLink.selfUrl();
    expect(selfLink.toDefinition().Sheets[0].Name).toBe(`to ${selfUrl} and ${selfUrl} sheet`);
    expect(selfLink.toDefinition().Sheets[0].TextBoxes[0].Content).toBe(
      `line\nnext to ${selfUrl} and ${selfUrl} `,
    );
    expect(JSON.stringify(selfLink.toCliInput(CliOperation.CREATE))).not.toContain(
      '${dashboard_self_url}',
    );
    // The self URL itself is substituted, in a console URL that names only tokens the app resolves.
    const custom = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      consoleUrlPattern: 'https://${region}.example.invalid/${id}',
    });
    const linked = new Dashboard(custom, 'Linked', {
      resourceId: 'Linked',
      name: 'Linked',
      definition: {
        sheets: [
          {
            sheetId: 's1',
            name: 's1',
            textBoxes: [
              { sheetTextBoxId: 't', content: '<a href="${dashboard_self_url}">${tenant}</a>' },
            ],
          },
        ],
        dataSetIdentifierDeclarations: [],
      },
      placeholders: { '${tenant}': 'T' },
    });
    expect(linked.toDefinition().Sheets[0].TextBoxes[0].Content).toBe(
      '<a href="https://us-east-1.example.invalid/Linked">T</a>',
    );
    // A key that sits in text the resource never substitutes is refused at construction, naming the key and where it sits: a
    // token left in a custom console URL, and a declaration's arn. Left alone, either would reach the service as written.
    const tokened = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      consoleUrlPattern: 'https://${region}.example.invalid/${tenant}/${id}',
    });
    expect(
      () =>
        new Dashboard(tokened, 'Linked', {
          resourceId: 'Linked',
          name: 'Linked',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          placeholders: { '${tenant}': 'T' },
        }),
    ).toThrow(
      "Linked: placeholder ${tenant} appears in the console URL of this resource (the app's consoleUrlPattern), which is never substituted",
    );
    expect(tokened.node.tryFindChild('Linked')).toBeUndefined();
    const ext = 'arn:aws:quicksight:us-east-1:other-acct:dataset/${tenant}';
    const declare = (id: string, placeholders: { [key: string]: string }) => () =>
      new Dashboard(app, id, {
        resourceId: id,
        name: id,
        definition: {
          sheets: [text('${tenant}')],
          dataSetIdentifierDeclarations: [{ identifier: 'ext', dataSetArn: ext }],
        },
        placeholders,
      });
    const keptTree = app.resources();
    expect(declare('Declared', { '${tenant}': 'T', '${n}': '' })).toThrow(
      'Declared: placeholder ${tenant} appears in the dataset arn of declaration ext, which is never substituted; write the arn out',
    );
    expect(app.node.tryFindChild('Declared')).toBeUndefined();
    expect(app.resources()).toEqual(keptTree);
    // The same declaration with keys that do not sit in its arn keeps the arn as written.
    const kept = declare('Kept', { '${n}': '' })();
    expect(kept.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: 'ext', DataSetArn: ext },
    ]);
  });
  it('refuses a placeholders value that is not a string, naming the key, where it was written as 1 or [object Object]', () => {
    const { app } = fixture();
    const kept = app.resources();
    for (const [value, id] of [
      [1, 'PNum'],
      [{ a: 1 }, 'PObj'],
      [null, 'PNull'],
      [['x'], 'PArr'],
    ] as Array<[unknown, string]>) {
      expect(
        () =>
          new Dashboard(app, id, {
            resourceId: id,
            name: id,
            definition: { sheets: [], dataSetIdentifierDeclarations: [] },
            placeholders: { '${brand}': value } as never,
          }),
      ).toThrow(`${id}: placeholders: the value of "\${brand}" must be a string`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
    expect(app.resources()).toEqual(kept);
    // An empty string is a string.
    expect(
      () =>
        new Dashboard(app, 'PEmpty', {
          resourceId: 'PEmpty',
          name: 'PEmpty',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          placeholders: { '${brand}': '' },
        }),
    ).not.toThrow();
  });
  it('refuses a placeholders key that is not shaped ${name}, which would rewrite member names or write past the dataset checks, and leaves no node', () => {
    const { app, orders } = fixture();
    const kept = app.resources();
    for (const key of [
      'Id',
      'Orders',
      'n',
      'dashboards',
      '${cfq:dataset:Orders}',
      '${}',
      '${a-b}',
      '${1a}',
      '${a b}',
      '${a}x',
      'x${a}',
      '$ {a}',
    ]) {
      expect(
        () =>
          new Dashboard(app, 'Shape', {
            resourceId: 'Shape',
            name: 'Shape',
            dataSets: [{ identifier: 'Orders', dataSet: orders }],
            definition: { sheets: [], dataSetIdentifierDeclarations: [] },
            placeholders: { [key]: 'x' },
          }),
      ).toThrow(
        `Shape: placeholders: key "${key}" must be shaped \${name}, with letters, digits and underscores only and no digit first`,
      );
    }
    expect(app.resources()).toEqual(kept);
    // The same refusal for an Analysis, whose base this is.
    expect(
      () =>
        new Analysis(app, 'ShapeA', {
          resourceId: 'ShapeA',
          name: 'ShapeA',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          placeholders: { SheetId: 'x' },
        }),
    ).toThrow('ShapeA: placeholders: key "SheetId" must be shaped ${name}');
    expect(app.resources()).toEqual(kept);
  });
  it('refuses an empty placeholders key and the reserved ${dashboard_self_url} key, which would change the definition without a word, and leaves no node', () => {
    const { app, orders } = fixture();
    const kept = app.resources();
    expect(
      () =>
        new Dashboard(app, 'EmptyKey', {
          resourceId: 'EmptyKey',
          name: 'EmptyKey',
          dataSets: [{ identifier: 'Orders', dataSet: orders }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          placeholders: { '': 'x' },
        }),
    ).toThrow('EmptyKey: placeholders: a key must not be empty');
    expect(
      () =>
        new Dashboard(app, 'SelfKey', {
          resourceId: 'SelfKey',
          name: 'SelfKey',
          dataSets: [{ identifier: 'Orders', dataSet: orders }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
          placeholders: { '${dashboard_self_url}': 'https://example.invalid/' },
        }),
    ).toThrow(
      'SelfKey: placeholders: "${dashboard_self_url}" is reserved; a Dashboard substitutes it itself and an Analysis refuses it, so choose a token of your own',
    );
    expect(app.resources()).toEqual(kept);
    expect(
      () =>
        new Dashboard(app, 'NoName', {
          resourceId: 'NoName',
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        } as never),
    ).toThrow('NoName: name must be 1 to 2048 characters');
    expect(app.resources()).toEqual(kept);
  });
  it('refuses a dataSets entry whose dataSetArn is a dataset placeholder: only a declaration the definition carried holds one, and a props entry would point its identifier at another dataset silently', () => {
    const { app, orders } = fixture();
    const kept = app.resources();
    expect(
      () =>
        new Dashboard(app, 'Aimed', {
          resourceId: 'Aimed',
          name: 'Aimed',
          dataSets: [
            { identifier: 'Orders', dataSet: orders },
            { identifier: 'x', dataSetArn: placeholder('Orders') },
          ],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow(
      'Aimed: dataSets[1] "x": dataSetArn must be a real arn, not the dataset placeholder ${cfq:dataset:Orders}; bind a DataSet with dataSet:',
    );
    // Its own placeholder is no better: nothing a props entry names is left to a later resolver.
    expect(
      () =>
        new Dashboard(app, 'Own', {
          resourceId: 'Own',
          name: 'Own',
          dataSets: [{ identifier: 'x', dataSetArn: placeholder('x') }],
          definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        }),
    ).toThrow('Own: dataSets[0] "x": dataSetArn must be a real arn, not the dataset placeholder');
    expect(app.resources()).toEqual(kept);
    // A declaration the definition carries keeps its placeholder, bound by a dataSets entry or left for the rule.
    expect(
      new Dashboard(app, 'Carried', {
        resourceId: 'Carried',
        name: 'Carried',
        definition: {
          sheets: [],
          dataSetIdentifierDeclarations: [{ identifier: 'x', dataSetArn: placeholder('x') }],
        },
      }).declarations(),
    ).toEqual([{ identifier: 'x', dataSetArn: placeholder('x') }]);
  });
  it('decides which declarations the definition carried by their identifier, not by their position in the array a subclass builds', () => {
    const { app, orders } = fixture();
    const own = 'arn:aws:quicksight:us-east-1:123456789012:dataset/Orders';
    const props = {
      resourceId: 'Reordered',
      name: 'Reordered',
      dataSets: [{ identifier: 'bound', dataSet: orders }],
    };
    const before = app.resources();
    // The definition-carried entry first, the props entry second: the member path still names the definition, where the arn is.
    let caught: unknown;
    try {
      new Probe(app, 'Reordered', props, [
        { identifier: 'hand', dataSetArn: own },
        { identifier: 'bound', dataSet: orders },
      ]);
    } catch (e) {
      caught = e;
    }
    expect(InAppDataSetArnError.isInAppDataSetArnError(caught)).toBe(true);
    expect((caught as Error).message).toBe(
      'Reordered definition.DataSetIdentifierDeclarations[hand].DataSetArn: use `dataSet:` for an in-app DataSet',
    );
    // The props entry's own member path stays the props one, whatever its place.
    let named: unknown;
    try {
      new Probe(
        app,
        'Named',
        { resourceId: 'Named', name: 'Named', dataSets: [{ identifier: 'hand', dataSetArn: own }] },
        [{ identifier: 'hand', dataSetArn: own }],
      );
    } catch (e) {
      named = e;
    }
    expect((named as Error).message).toBe(
      'Named dataSets[hand].dataSetArn: use `dataSet:` for an in-app DataSet',
    );
    expect(app.resources()).toEqual(before);
  });
  it('refuses link-sharing permissions that repeat a principal, an empty, over-long or mistyped version description, an empty theme arn, and empty, mistyped, blank or over-long arrays at construction, and leaves no node', () => {
    const { app, orders } = fixture();
    const reader = Permissions.namespacePrincipal(
      app.identity,
      'default',
      QuickSightActions.DASHBOARD_READER,
    );
    const kept = app.resources();
    const make = (id: string, extra: object) => () =>
      new Dashboard(app, id, {
        resourceId: id,
        name: id,
        dataSets: [{ identifier: 'Orders', dataSet: orders }],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        ...extra,
      });
    // The refusal names the construct and the prop (one principal may sit in both `permissions` and `linkSharingPermissions`
    // legitimately), and the node is out of the tree before anything else runs.
    expect(make('Dup', { linkSharingPermissions: [reader, reader] })).toThrow(
      `Dup: linkSharingPermissions: Permissions: principal "${reader.principal}" appears twice; merge the action sets`,
    );
    expect(app.node.tryFindChild('Dup')).toBeUndefined();
    expect(app.resources()).toEqual(kept);
    expect(make('EmptyVersion', { versionDescription: '' })).toThrow(
      'EmptyVersion: versionDescription must not be empty; give a description or omit it',
    );
    expect(make('LongVersion', { versionDescription: 'v'.repeat(513) })).toThrow(
      'LongVersion: versionDescription must be 1 to 512 characters',
    );
    // null is not absent: a null or a non-string is refused by name, where a length read on it would throw past the undo.
    expect(make('NullVersion', { versionDescription: null })).toThrow(
      'NullVersion: versionDescription must be a string',
    );
    expect(make('NumVersion', { versionDescription: 7 })).toThrow(
      'NumVersion: versionDescription must be a string',
    );
    expect(make('EmptyTheme', { themeArn: '' })).toThrow(
      'EmptyTheme: themeArn must not be empty; give an arn or omit it',
    );
    // CreateDashboard: LinkEntities holds at most 5 items of 1 to 1024 characters, each an analysis arn.
    const analysisArn = (n: number | string) =>
      `arn:aws:quicksight:us-east-1:123456789012:analysis/a${n}`;
    const linkRows: Array<[string, string[], string]> = [
      [
        'SixLinks',
        [1, 2, 3, 4, 5, 6].map(analysisArn),
        'linkEntities must hold at most 5 analysis arns, got 6',
      ],
      ['LongLink', [analysisArn('x'.repeat(1010))], 'linkEntities[0] must be 1 to 1024 characters'],
      ['NotArn', ['analysis/a1'], 'linkEntities[0] must be an analysis arn'],
      [
        'DashboardArn',
        ['arn:aws:quicksight:us-east-1:123456789012:dashboard/d1'],
        'linkEntities[0] must be an analysis arn',
      ],
    ];
    for (const [id, linkEntities, tail] of linkRows) {
      expect(make(id, { linkEntities })).toThrow(`${id}: ${tail}`);
    }
    expect(make('EmptyLinks', { linkEntities: [] })).toThrow(
      'EmptyLinks: linkEntities must not be empty; give at least one analysis arn or omit it',
    );
    expect(make('NullLinks', { linkEntities: null })).toThrow(
      'NullLinks: linkEntities must be an array of strings',
    );
    expect(make('BlankLinks', { linkEntities: [''] })).toThrow(
      'BlankLinks: linkEntities[0] must not be empty; remove the entry',
    );
    expect(make('NumLinks', { linkEntities: [1] })).toThrow(
      'NumLinks: linkEntities must be an array of strings',
    );
    expect(make('EmptyFolders', { folderArns: [] })).toThrow(
      'EmptyFolders: folderArns must not be empty; give at least one folder arn or omit it',
    );
    expect(make('NullFolder', { folderArns: [null] })).toThrow(
      'NullFolder: folderArns must be an array of strings',
    );
    expect(make('BlankFolder', { folderArns: [''] })).toThrow(
      'BlankFolder: folderArns[0] must not be empty; remove the entry',
    );
    // CreateDashboard and CreateAnalysis list FolderArns as 1 item at most.
    expect(
      make('TwoFolders', {
        folderArns: [
          'arn:aws:quicksight:us-east-1:123456789012:folder/a',
          'arn:aws:quicksight:us-east-1:123456789012:folder/b',
        ],
      }),
    ).toThrow('TwoFolders: folderArns must hold at most 1 folder arn, got 2');
    expect(app.resources()).toEqual(kept);
    // The bound itself is kept: 512 characters pass, and the theme arn is written.
    const ok = make('Edge', {
      versionDescription: 'v'.repeat(512),
      themeArn: 'arn:aws:quicksight::aws:theme/MIDNIGHT',
      linkEntities: [1, 2, 3, 4, 5].map(analysisArn),
    })();
    expect(ok.toCliInput(CliOperation.CREATE).LinkEntities).toHaveLength(5);
    expect(ok.toCliInput(CliOperation.CREATE).VersionDescription).toHaveLength(512);
    expect(ok.toCliInput(CliOperation.CREATE).ThemeArn).toBe(
      'arn:aws:quicksight::aws:theme/MIDNIGHT',
    );
  });
  it('takes the construction-time app read of a hand-written arn through the undo path, under a root that is no QuickSightApp', () => {
    const root = new Construct(undefined as never, '');
    let caught: unknown;
    try {
      new Dashboard(root, 'Hand', {
        resourceId: 'Hand',
        name: 'Hand',
        dataSets: [
          { identifier: 'ext', dataSetArn: 'arn:aws:quicksight:us-east-1:other-acct:dataset/x' },
        ],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      });
    } catch (e) {
      caught = e;
    }
    expect((caught as Error).message).toBe(
      'Dashboard at Hand: the construct tree root must be a QuickSightApp',
    );
    expect(root.node.tryFindChild('Hand')).toBeUndefined();
  });
  it('keeps a __proto__ identifier in the rule context a Dashboard builds', () => {
    const seen: RuleContext[] = [];
    const probe: IRule = {
      id: 'CFQ-TEST-008',
      severity: RuleSeverity.ERROR,
      summary: 'records the context it is given',
      check: (ctx) => {
        seen.push(ctx);
        return [];
      },
    };
    const probed = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      rules: new RuleEngine([probe]),
    });
    const source = new DataSource(probed, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    const inner = new DataSet(probed, 'Orders', {
      resourceId: 'Orders',
      name: 'Orders',
      dataSource: source,
      table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
    });
    const d = new Dashboard(probed, 'Proto', {
      resourceId: 'Proto',
      name: 'Proto',
      dataSets: [{ identifier: '__proto__', dataSet: inner }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    expect(d.validate()).toEqual([]);
    const ctx = seen.find((c) => c.resourceId === 'Proto')!;
    expect(Object.keys(ctx.datasetSchemas!)).toEqual(['__proto__']);
    expect(ctx.knownDatasetIdentifiers).toEqual(['__proto__']);
    expect(d.toDefinition().DataSetIdentifierDeclarations).toEqual([
      { Identifier: '__proto__', DataSetArn: inner.arn },
    ]);
  });
  it('validate() returns CFQ-DATASET-009 for a declaration that binds a DataSet the simulator refused, and the standard DATASET findings for an unbound placeholder', () => {
    const { app, source, table, orders } = fixture();
    const u = new Dashboard(app, 'U', {
      resourceId: 'U',
      name: 'U',
      definition: {
        sheets: [],
        dataSetIdentifierDeclarations: [
          { identifier: 'Returns', dataSetArn: placeholder('Returns') },
        ],
      },
    });
    // The standard rule set holds the DATASET rules, so an unbound placeholder is their business: CFQ-DATASET-004 refuses the
    // placeholder no declaration binds, and CFQ-DATASET-008 warns that the dataset's schema was not supplied. Nothing else fires.
    expect(u.validate()).toEqual([
      {
        ruleId: 'CFQ-DATASET-004',
        severity: RuleSeverity.ERROR,
        path: '/DataSetIdentifierDeclarations/0/DataSetArn',
        message:
          "placeholder ${cfq:dataset:Returns} names dataset 'Returns', which no declaration of this resource binds and no supplied datasetSchemas key names, so no resolver can fill it",
      },
      {
        ruleId: 'CFQ-DATASET-008',
        severity: RuleSeverity.WARNING,
        path: '/DataSetIdentifierDeclarations/0/Identifier',
        message:
          "no schema was supplied for dataset 'Returns'; its column references and field types were not checked",
      },
    ]);
    const refusedAt = {
      stepIndex: 1,
      stepId: 'filter-1',
      kind: 'filterOperation',
      ruleId: 'CFQ-DATAPREP-001',
      message: "unknown column 'nope'",
    };
    const run = jest.spyOn(DataPrepSimulator.prototype, 'run').mockReturnValue({
      schema: [],
      findings: [
        {
          ruleId: 'CFQ-DATAPREP-001',
          severity: RuleSeverity.ERROR,
          path: 'dataprep/filter-1',
          message: "unknown column 'nope'",
        },
      ],
      refusedAt,
    });
    try {
      const chain: IDataPrep = {
        version: DataPrepVersion.V3,
        requiresSpice: false,
        toDataSetProperties: () => ({}),
      };
      const refused = new DataSet(app, 'Refused', {
        resourceId: 'Refused',
        name: 'Refused',
        dataSource: source,
        table,
        dataPrep: chain,
      });
      const d = new Dashboard(app, 'OverRefused', {
        resourceId: 'OverRefused',
        name: 'OverRefused',
        dataSets: [
          { identifier: 'good', dataSet: orders },
          { identifier: 'bad', dataSet: refused },
          // The control: an unrefused declaration with no schema (an arn binding) still reads CFQ-DATASET-008.
          {
            identifier: 'ext',
            dataSetArn: 'arn:aws:quicksight:us-east-1:123456789012:dataset/ext',
          },
        ],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      });
      // The refused declaration is the second in the rendered DataSetIdentifierDeclarations (declaration order). Its schema is
      // left out of the map, but the refusal is its one finding: the construct drops CFQ-DATASET-008's unchecked-schema warning
      // for a declaration CFQ-DATASET-009 reports, while the unrefused arn declaration keeps its warning.
      const findings = d.validate();
      expect(findings.filter((f) => f.ruleId === 'CFQ-DATASET-008').map((f) => f.path)).toEqual([
        '/DataSetIdentifierDeclarations/2/Identifier',
      ]);
      expect(findings).toEqual([
        {
          ruleId: 'CFQ-DATASET-008',
          severity: RuleSeverity.WARNING,
          path: '/DataSetIdentifierDeclarations/2/Identifier',
          message:
            "no schema was supplied for dataset 'ext'; its column references and field types were not checked",
        },
        {
          ruleId: 'CFQ-DATASET-009',
          severity: RuleSeverity.ERROR,
          path: '/DataSetIdentifierDeclarations/1',
          message: 'bound DataSet Refused was refused: CFQ-DATAPREP-001',
        },
      ]);
      // The drop is a real suppression keyed on the rule itself: CFQ-DATASET-008, run on this definition with no schema supplied,
      // reports the refused declaration at the path the construct filters on, and validate() does not carry that finding. If the
      // rule's id or its path shape changes, the first expectation names the new path and the second fails until the filter follows.
      const unchecked = CFQ_DATASET_008.check({
        resourceType: ResourceType.DASHBOARD,
        resourceId: 'OverRefused',
        definition: d.toDefinition(),
        datasetSchemas: {},
      });
      const refusedPath = '/DataSetIdentifierDeclarations/1/Identifier';
      expect(unchecked.map((f) => f.path)).toContain(refusedPath);
      expect(unchecked.every((f) => f.ruleId === CFQ_DATASET_008.id)).toBe(true);
      expect(findings.map((f) => f.path)).not.toContain(refusedPath);
      // Its schema is left out, and the identifier is still a known one, so CFQ-DATASET-004 does not flag it.
      expect(
        (d as unknown as { datasetSchemasForRules(): unknown }).datasetSchemasForRules(),
      ).toEqual({ good: [{ name: 'amount', qsType: 'DECIMAL' }] });
      expect(
        (d as unknown as { _knownDatasetIdentifiers(): unknown })._knownDatasetIdentifiers(),
      ).toEqual(['good', 'bad', 'ext']);
    } finally {
      run.mockRestore();
    }
  });
  it("a refused declaration with no path from the rule's helper suppresses nothing: CFQ-DATASET-008's own crash finding, at the empty path, survives", () => {
    const crash: IRule = {
      id: CFQ_DATASET_008.id,
      severity: RuleSeverity.WARNING,
      summary: 'crashes',
      check: () => {
        throw new Error('boom');
      },
    };
    const app = new QuickSightApp({
      awsAccountId: '123456789012',
      region: 'us-east-1',
      rules: new RuleEngine([crash]),
    });
    const source = new DataSource(app, 'Warehouse', {
      resourceId: 'Warehouse',
      name: 'Warehouse',
      typeProp: 'REDSHIFT',
    });
    // A v2 chain whose right side has no columns and no schema anywhere is refused by the simulator at its join.
    const refused = new DataSet(app, 'Refused', {
      resourceId: 'Refused',
      name: 'Refused',
      dataSource: source,
      table: { name: 'orders', columns: [{ name: 'amount', qsType: QsType.DECIMAL }] },
      dataPrep: new DataPrepV2(
        [],
        [
          {
            right: { physicalTableId: 'lookup', table: { name: 'lookup', columns: [] } },
            joinType: JoinType.LEFT,
            on: [{ left: 'amount', right: 'k' }],
          },
        ],
      ),
    });
    expect(refused.dataPrepRefusal).toBeDefined();
    const d = new Dashboard(app, 'NoPath', {
      resourceId: 'NoPath',
      name: 'NoPath',
      dataSets: [{ identifier: 'bad', dataSet: refused }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
    });
    // The helper answers once with no entry for the declared identifier, as if the path were lost.
    const lost = jest.spyOn(scopes, 'declaredIdentifiers').mockReturnValueOnce(new Map());
    let findings: ReturnType<Dashboard['validate']>;
    try {
      findings = d.validate();
    } finally {
      lost.mockRestore();
    }
    expect(findings.map((f) => f.ruleId)).toContain('CFQ-DATASET-009');
    const crashed = findings.filter((f) => f.ruleId === CFQ_DATASET_008.id && f.path === '');
    expect(crashed).toHaveLength(1);
    expect(crashed[0]!.message).toContain('threw: boom');
  });
  it('refuses a definition, a publish options struct, placeholders or a validation strategy that is not plain data by name, and leaves no node', () => {
    const { app, orders } = fixture();
    const rows: Array<[string, { [key: string]: unknown }]> = [
      [
        'definition',
        { definition: { sheets: [], dataSetIdentifierDeclarations: [], fn: () => 1 } },
      ],
      ['publishOptions', { publishOptions: { fn: () => 1 } }],
      ['placeholders', { placeholders: { '${a}': () => 'x' } }],
      ['validationStrategy', { validationStrategy: { mode: Symbol('STRICT') } }],
    ];
    for (const [member, override] of rows) {
      const id = `Plain${member}`;
      expect(
        () =>
          new Dashboard(app, id, {
            resourceId: id,
            name: id,
            dataSets: [{ identifier: 'Orders', dataSet: orders }],
            definition: { sheets: [], dataSetIdentifierDeclarations: [] },
            ...override,
          } as never),
      ).toThrow(`${id}: ${member} must be plain data (objects, arrays and scalars)`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });
});

describe('the public grants and tags are frozen deep copies, and every rendering reads a private copy', () => {
  const granted = () => {
    const { app, orders } = fixture();
    const reader = Permissions.namespacePrincipal(
      app.identity,
      'default',
      QuickSightActions.DASHBOARD_READER,
    );
    const d = new Dashboard(app, 'Granted', {
      resourceId: 'Granted',
      name: 'Granted',
      dataSets: [{ identifier: 'Orders', dataSet: orders }],
      definition: { sheets: [], dataSetIdentifierDeclarations: [] },
      permissions: [reader],
      linkSharingPermissions: [reader],
      tags: { team: 'bi' },
    });
    const rendered = () =>
      JSON.stringify([
        d.toCliInput(CliOperation.CREATE),
        d.toCliInput(CliOperation.UPDATE),
        d.toPermissionsCliInput(),
        d.toCloudFormation(),
      ]);
    return { d, reader, rendered };
  };
  type Grant = { principal: string; actions: string[] };
  it("an edit of the caller's own grant object after construction renders nothing new", () => {
    const { reader, rendered } = granted();
    const before = rendered();
    (reader as Grant).actions.push('quicksight:DeleteDashboard');
    (reader as Grant).principal = 'arn:aws:iam::123456789012:user/stranger';
    expect(rendered()).toBe(before);
    expect(before).not.toContain('Delete');
    expect(before).not.toContain('stranger');
  });
  it('a push onto permissions or linkSharingPermissions and a tag edit each throw and render nothing; a grant object a consumer is handed is a plain object whose edit renders nothing', () => {
    const { d, rendered } = granted();
    const before = rendered();
    const stranger = Permissions.principal('arn:aws:iam::123456789012:user/stranger', [
      'quicksight:DeleteDashboard',
    ]);
    expect(() => d.permissions.push(stranger)).toThrow(TypeError);
    expect(() => d.linkSharingPermissions.push(stranger)).toThrow(TypeError);
    expect(() => {
      d.tags.owner = 'stranger';
    }).toThrow(TypeError);
    expect(() => {
      delete d.tags.team;
    }).toThrow(TypeError);
    // The outer arrays are frozen and the grants are not: a struct value returned to a jsii consumer takes an object id.
    expect(Object.isFrozen(d.permissions)).toBe(true);
    expect(Object.isFrozen(d.linkSharingPermissions)).toBe(true);
    expect(Object.isFrozen(d.permissions[0])).toBe(false);
    expect(Object.isFrozen((d.permissions[0] as Grant).actions)).toBe(false);
    expect(Object.isFrozen(d.linkSharingPermissions[0])).toBe(false);
    (d.permissions[0] as Grant).actions.push('quicksight:DeleteDashboard');
    (d.permissions[0] as Grant).principal = 'arn:aws:iam::123456789012:user/stranger';
    (d.linkSharingPermissions[0] as Grant).actions.push('quicksight:X');
    expect(rendered()).toBe(before);
    expect(before).not.toContain('stranger');
    expect(before).not.toContain('Delete');
  });
  it('each read of permissions and linkSharingPermissions is a new frozen copy of what is rendered: an edit of a grant read earlier is seen by no later read and by no rendering', () => {
    const { d, rendered } = granted();
    const before = rendered();
    const first = d.permissions;
    const second = d.permissions;
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
    expect(() => first.push({ principal: 'x', actions: [] })).toThrow(TypeError);
    (first[0] as Grant).actions.push('quicksight:DeleteDashboard');
    (d.linkSharingPermissions[0] as Grant).actions.push('quicksight:X');
    expect(d.permissions).toEqual(second);
    expect((d.permissions[0] as Grant).actions).not.toContain('quicksight:DeleteDashboard');
    expect((d.linkSharingPermissions[0] as Grant).actions).not.toContain('quicksight:X');
    expect(rendered()).toBe(before);
  });
  it('a link arn that carries a placeholder or a token and trailing text is refused as its plain twin is', () => {
    const { app, orders } = fixture();
    const make = (id: string, linkEntities: string[]) => () =>
      new Dashboard(app, id, {
        resourceId: id,
        name: id,
        dataSets: [{ identifier: 'Orders', dataSet: orders }],
        definition: { sheets: [], dataSetIdentifierDeclarations: [] },
        linkEntities,
      });
    for (const [id, bad] of [
      ['PlaceholderTrailing', 'arn:aws:quicksight:{{region}}:{{account}}:analysis/a1 junk'],
      ['TokenTrailing', 'arn:aws:quicksight:${Token[AWS.Region.4]}:123456789012:analysis/a1 junk'],
      ['PartitionTokenHash', 'arn:${Token[AWS.Partition.7]}:quicksight:us-east-1:1:analysis/a#b'],
    ]) {
      expect(make(id, [bad])).toThrow(`${id}: linkEntities[0] must be an analysis arn`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });
  it('refuses a theme that is not a Theme construct, a null included', () => {
    const { app, orders } = fixture();
    for (const [id, bad] of [
      ['DataSetTheme', orders],
      ['NullTheme', null],
      ['PlainTheme', {}],
    ] as const) {
      expect(
        () =>
          new Dashboard(app, id, {
            resourceId: id,
            name: id,
            dataSets: [{ identifier: 'Orders', dataSet: orders }],
            definition: { sheets: [], dataSetIdentifierDeclarations: [] },
            theme: bad as never,
          }),
      ).toThrow(`${id}: theme must be a Theme construct`);
      expect(app.node.tryFindChild(id)).toBeUndefined();
    }
  });
});
