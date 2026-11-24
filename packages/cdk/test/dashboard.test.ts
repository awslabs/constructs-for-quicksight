// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  Dashboard,
  DataSet,
  FormulaPayloadBody,
  QuickSightApp,
  QuickSightResource,
  ResourceType,
} from '@cfq/core';
import { ContentUrlTooLongError, decodeLineage, FRAGMENT_PREFIX } from '@cfq/widgets';
import { StubResource } from './helpers/stub-resource';
import { CdkConstants } from '../src/constants';
import { QuickSightDashboard } from '../src/dashboard';
import { QuickSightDataSet } from '../src/data-set';
import { StaticAssets } from '../src/static-assets';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-cdk-'));
const core = (props: { consoleUrlPattern?: string } = {}) =>
  new QuickSightApp({ awsAccountId: '123456789012', region: 'us-east-1', outdir: tmp(), ...props });
// The feature flag makes Stack.partition the literal 'aws' for a known region (off, it is a Ref AWS::Partition
// token and every self URL becomes an Fn::Join), so the tests below compare URLs as strings.
const cdk = () =>
  new Stack(new App({ context: { '@aws-cdk/core:enablePartitionLiterals': true } }), 'TestStack', {
    env: { account: '123456789012', region: 'eu-west-1' },
  });
// A formula payload body with no datasets and the one dashboard the fixtures adapt.
const payload: FormulaPayloadBody = {
  d: [],
  dashboards: [{ name: 'Dash', id: 'dash', sheets: [], formulas: [] }],
  topics: [],
  cadences: [],
};

interface Joined {
  'Fn::Join': [string, unknown[]];
}
interface RenderedSheet {
  Visuals: { CustomContentVisual: { ChartConfiguration: { ContentUrl: Joined } } }[];
  TextBoxes: { Content: Joined }[];
}
const firstDashboard = (stack: Stack) =>
  Object.values(Template.fromStack(stack).findResources('AWS::QuickSight::Dashboard'))[0];

function fixture(app: QuickSightApp, contentUrl: string, content = 'plain') {
  const ds = new StubResource(app, 'Sales', {
    resourceType: ResourceType.DATA_SET,
    resourceId: 'sales',
    cfnType: 'AWS::QuickSight::DataSet',
    properties: {
      AwsAccountId: '123456789012',
      DataSetId: 'sales',
      ImportMode: 'SPICE',
      PhysicalTableMap: {},
    },
  });
  const dash = new StubResource(app, 'Dash', {
    resourceType: ResourceType.DASHBOARD,
    resourceId: 'dash',
    cfnType: 'AWS::QuickSight::Dashboard',
    dependencies: [ds],
    properties: {
      AwsAccountId: '123456789012',
      DashboardId: 'dash',
      Name: 'Dash',
      Definition: {
        DataSetIdentifierDeclarations: [{ Identifier: 'Sales', DataSetArn: ds.arn }],
        Sheets: [
          {
            SheetId: 's1',
            Visuals: [
              {
                CustomContentVisual: {
                  VisualId: 'v1',
                  DataSetIdentifier: 'Sales',
                  ChartConfiguration: {
                    ContentUrl: contentUrl,
                    ContentType: 'OTHER_EMBEDDED_CONTENT',
                  },
                },
              },
            ],
            TextBoxes: [{ SheetTextBoxId: 't1', Content: content }],
          },
        ],
      },
      DashboardPublishOptions: { DataPointMenuLabelOption: { AvailabilityStatus: 'DISABLED' } },
    },
  });
  return { ds, dash };
}

describe('QuickSightDashboard', () => {
  test('emits the dashboard with its Definition, publish options and data set dependency', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(app, 'https://example.com/static.html');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const adapter = new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
    });
    expect(adapter.cfn.cfnResourceType).toBe('AWS::QuickSight::Dashboard');
    const t = Template.fromStack(stack);
    const dsId = Object.keys(t.findResources('AWS::QuickSight::DataSet'))[0];
    t.hasResource('AWS::QuickSight::Dashboard', { DependsOn: [dsId] });
    t.hasResourceProperties('AWS::QuickSight::Dashboard', {
      DashboardId: 'dash',
      Name: 'Dash',
      DashboardPublishOptions: { DataPointMenuLabelOption: { AvailabilityStatus: 'DISABLED' } },
      Definition: {
        ...dash.toDefinition(),
        DataSetIdentifierDeclarations: [
          { Identifier: 'Sales', DataSetArn: { 'Fn::GetAtt': [dsId, 'Arn'] } },
        ],
      },
    });
  });

  test('substitutes ${katex_widget_url} from StaticAssets', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(
      app,
      '${katex_widget_url}?table=../formulas/sales-0123456789ab.json',
    );
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const assets = new StaticAssets(stack, 'Assets');
    new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      staticAssets: assets,
    });
    const rendered = firstDashboard(stack);
    const sheet: RenderedSheet = rendered.Properties.Definition.Sheets[0];
    const url = sheet.Visuals[0].CustomContentVisual.ChartConfiguration.ContentUrl[
      'Fn::Join'
    ][1] as [string, { 'Fn::GetAtt': string[] }, string];
    expect(url[0]).toBe('https://');
    expect(url[1]['Fn::GetAtt'][1]).toBe('DomainName');
    expect(url[2]).toMatch(
      /^\/static\/katex-[0-9a-f]{12}\.html\?table=\.\.\/formulas\/sales-0123456789ab\.json$/,
    );
    // the page the URL names is uploaded before the dashboard is created
    const deployments = Object.keys(
      Template.fromStack(stack).findResources('Custom::CDKBucketDeployment'),
    );
    expect(deployments).toHaveLength(1);
    expect(rendered.DependsOn).toEqual(expect.arrayContaining(deployments));
  });

  test('builds the swimlane URL for ${lineage_viewer_url} from lineage.payload, and substitutes ${formulas_base_url}, from StaticAssets', () => {
    const stack = cdk();
    const app = core();
    // the swimlane ContentUrl is the bare placeholder: core builds the body and writes no fragment
    const { ds, dash } = fixture(
      app,
      '${lineage_viewer_url}',
      '<a href="${formulas_base_url}sales-0123456789ab.json">json</a>',
    );
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      staticAssets: new StaticAssets(stack, 'Assets'),
      lineage: { payload },
    });
    const sheet: RenderedSheet = firstDashboard(stack).Properties.Definition.Sheets[0];
    // after the distribution domain token: the page and the fragment the adapter appended
    const tail = sheet.Visuals[0].CustomContentVisual.ChartConfiguration.ContentUrl[
      'Fn::Join'
    ][1][2] as string;
    expect(tail).toMatch(/^\/static\/lineage-[0-9a-f]{12}\.html#v=1&l=.+$/);
    const fragment = tail.slice(tail.indexOf('#'));
    expect(fragment.startsWith(FRAGMENT_PREFIX)).toBe(true);
    const decoded = decodeLineage(fragment.slice(FRAGMENT_PREFIX.length)); // round-trips through the widgets' decoder
    expect(decoded.d).toEqual([]);
    expect((decoded.dashboards[0] as { id: string }).id).toBe('dash');
    expect(
      Annotations.fromStack(stack).findWarning(
        '*',
        Match.stringLikeRegexp('the lineage viewer URL is tight'),
      ),
    ).toEqual([]); // the default viewer-URL assumption leaves ample headroom
    expect(sheet.TextBoxes[0].Content['Fn::Join'][1][0]).toBe('<a href="https://');
    expect(sheet.TextBoxes[0].Content['Fn::Join'][1][2]).toBe(
      '/formulas/sales-0123456789ab.json">json</a>',
    );
  });

  test('assumes the length of a default distribution domain for the viewer URL token when none is given', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(app, '${lineage_viewer_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const assets = new StaticAssets(stack, 'Assets');
    // the widgets budget adds the assumed length per token to the URL's literal parts, so the default is the
    // domain's length (29 for d111111abcdef8.cloudfront.net), and a few dozen fragment characters leave the
    // budget far from tight; the same domain given explicitly renders the same dashboard
    new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      staticAssets: assets,
      lineage: { payload },
    });
    expect(Annotations.fromStack(stack).findWarning('*', Match.anyValue())).toEqual([]);
    const explicit = cdk();
    const other = fixture(core(), '${lineage_viewer_url}');
    new QuickSightDataSet(explicit, 'Sales', { source: other.ds as unknown as DataSet });
    new QuickSightDashboard(explicit, 'Dash', {
      source: other.dash as unknown as Dashboard,
      staticAssets: new StaticAssets(explicit, 'Assets'),
      lineage: { payload, assumedViewerUrlLength: 'd111111abcdef8.cloudfront.net'.length },
    });
    expect(firstDashboard(explicit).Properties.Definition).toEqual(
      firstDashboard(stack).Properties.Definition,
    );
  });

  test('surfaces a tight URL budget as a synth warning, refuses a swimlane URL past 2048, and refuses ${lineage_viewer_url} with no lineage or with a hand-written fragment', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(app, '${lineage_viewer_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const assets = new StaticAssets(stack, 'Assets'); // a token viewer URL: budget() and url() read assumedViewerUrlLength
    // the fragment is a few dozen characters, so 1900 assumed leaves under MARGIN_WARNING_THRESHOLD (256) of the 2048
    new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      staticAssets: assets,
      lineage: { payload, assumedViewerUrlLength: 1900 },
    });
    expect(
      Annotations.fromStack(stack).findWarning(
        '*',
        Match.stringLikeRegexp('the lineage viewer URL is tight: .* left \\(under 256\\)'),
      ),
    ).toHaveLength(1);
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash2', {
          source: dash as unknown as Dashboard,
          staticAssets: assets,
          lineage: { payload, assumedViewerUrlLength: 2048 },
        }),
    ).toThrow(ContentUrlTooLongError); // SwimlanePayload.url refuses past CONTENT_URL_MAX; this package does not duplicate the guard
    // a core resource is adapted once, so the no-lineage case gets its own source
    const { dash: noLineage } = fixture(core(), '${lineage_viewer_url}');
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash3', {
          source: noLineage as unknown as Dashboard,
          staticAssets: assets,
        }),
    ).toThrow(
      /TestStack\/Dash3: unresolved placeholders in the dashboard definition: Definition\.Sheets\[0\]\.Visuals\[0\]\.CustomContentVisual\.ChartConfiguration\.ContentUrl: \$\{lineage_viewer_url\} \(pass staticAssets and lineage/,
    );
    const { dash: withFragment } = fixture(core(), '${lineage_viewer_url}#v=1&l=eJw'); // a fragment written by hand would double up with the one the adapter appends
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash4', {
          source: withFragment as unknown as Dashboard,
          staticAssets: assets,
          lineage: { payload },
        }),
    ).toThrow(/must stand alone in its value when lineage is given/);
  });

  test("passes the id of the payload's one dashboard, and refuses a payload with several", () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(app, '${lineage_viewer_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const assets = new StaticAssets(stack, 'Assets');
    const renamed: FormulaPayloadBody = {
      ...payload,
      dashboards: [{ name: 'Dash', id: 'builder-name', sheets: [], formulas: [] }],
    };
    new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      staticAssets: assets,
      lineage: { payload: renamed },
    });
    const sheet: RenderedSheet = firstDashboard(stack).Properties.Definition.Sheets[0];
    const tail = sheet.Visuals[0].CustomContentVisual.ChartConfiguration.ContentUrl[
      'Fn::Join'
    ][1][2] as string;
    const decoded = decodeLineage(tail.slice(tail.indexOf('#') + FRAGMENT_PREFIX.length));
    expect((decoded.dashboards[0] as { id: string }).id).toBe('builder-name');
    const several: FormulaPayloadBody = {
      ...payload,
      dashboards: [...payload.dashboards, { name: 'Other', id: 'other', sheets: [], formulas: [] }],
    };
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash2', {
          source: dash as unknown as Dashboard,
          staticAssets: assets,
          lineage: { payload: several },
        }),
    ).toThrow(
      /TestStack\/Dash2: lineage\.payload must carry exactly one dashboard; it has: dash, other/,
    );
  });

  test('ignores assumedViewerUrlLength with a custom domain, whose viewer URL is a literal', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(app, '${lineage_viewer_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const certificate = Certificate.fromCertificateArn(
      stack,
      'Cert',
      'arn:aws:acm:us-east-1:123456789012:certificate/11111111-2222-3333-4444-555555555abc',
    );
    const assets = new StaticAssets(stack, 'Assets', {
      certificate,
      domainNames: ['w.example.com'],
    });
    // the widgets budget measures a literal viewer URL itself; a forwarded assumed length is not read
    new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      staticAssets: assets,
      lineage: { payload, assumedViewerUrlLength: 5 },
    });
    const sheet: RenderedSheet = firstDashboard(stack).Properties.Definition.Sheets[0];
    const url = sheet.Visuals[0].CustomContentVisual.ChartConfiguration
      .ContentUrl as unknown as string;
    expect(url).toMatch(/^https:\/\/w\.example\.com\/static\/lineage-[0-9a-f]{12}\.html#v=1&l=/);
    expect(Annotations.fromStack(stack).findWarning('*', Match.anyValue())).toEqual([]);
  });

  test('refuses a katex placeholder with no staticAssets', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(
      app,
      '${katex_widget_url}?table=../formulas/sales-0123456789ab.json',
    );
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(
      () => new QuickSightDashboard(stack, 'Dash', { source: dash as unknown as Dashboard }),
    ).toThrow(
      /TestStack\/Dash: unresolved placeholders in the dashboard definition: Definition\.Sheets\[0\]\.Visuals\[0\]\.CustomContentVisual\.ChartConfiguration\.ContentUrl: \$\{katex_widget_url\} \(pass staticAssets\)/,
    );
  });

  test('refuses a placeholders key that names a reserved placeholder', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(app, 'https://example.com/x');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash', {
          source: dash as unknown as Dashboard,
          placeholders: {
            [CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER]: 'https://example.com/widget.html',
          },
        }),
    ).toThrow(
      /TestStack\/Dash: placeholders may not name a reserved placeholder \(\$\{katex_widget_url\}\); \$\{katex_widget_url\}, \$\{lineage_viewer_url\} and \$\{formulas_base_url\} come from staticAssets and \$\{dashboard_self_url\} from consoleUrlPattern/,
    );
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash2', {
          source: dash as unknown as Dashboard,
          placeholders: { [CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER]: 'https://example.com/d' },
        }),
    ).toThrow(
      /TestStack\/Dash2: placeholders may not name a reserved placeholder \(\$\{dashboard_self_url\}\)/,
    );
  });

  test('refuses a logo placeholder with no placeholders entry, and substitutes it when given', () => {
    const stack = cdk();
    const app = core();
    const { ds, dash } = fixture(app, '${logo_html_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(
      () => new QuickSightDashboard(stack, 'Dash', { source: dash as unknown as Dashboard }),
    ).toThrow(/\$\{logo_html_url\} \(pass placeholders\)/);
    new QuickSightDashboard(stack, 'Dash2', {
      source: dash as unknown as Dashboard,
      placeholders: { '${logo_html_url}': 'https://example.com/logo.html' },
    });
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: Match.objectLike({
        Sheets: [
          Match.objectLike({
            Visuals: [
              {
                CustomContentVisual: Match.objectLike({
                  ChartConfiguration: {
                    ContentUrl: 'https://example.com/logo.html',
                    ContentType: 'OTHER_EMBEDDED_CONTENT',
                  },
                }),
              },
            ],
          }),
        ],
      }),
    });
  });

  test('substitutes ${dashboard_self_url} with the default pattern using the stack region and partition and the dashboard id', () => {
    const stack = cdk();
    const app = core(); // the core app says us-east-1; the stack, where the dashboard deploys, is eu-west-1
    const { ds, dash } = fixture(
      app,
      'https://example.com/x',
      '<a href="${dashboard_self_url}/sheets/s2">x</a>',
    );
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const adapter = new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
    });
    expect(adapter.consoleUrl).toBe(
      'https://eu-west-1.quicksight.aws.amazon.com/sn/dashboards/dash',
    );
    expect(CdkConstants.DEFAULT_CONSOLE_URL_PATTERN).toBe(
      QuickSightApp.DEFAULT_CONSOLE_URL_PATTERN,
    );
    expect(CdkConstants.DEFAULT_CONSOLE_URL_PATTERN).toBe(
      'https://${region}.quicksight.${partition}.amazon.com/sn/dashboards/${id}',
    );
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: Match.objectLike({
        Sheets: [
          Match.objectLike({
            TextBoxes: [
              {
                SheetTextBoxId: 't1',
                Content:
                  '<a href="https://eu-west-1.quicksight.aws.amazon.com/sn/dashboards/dash/sheets/s2">x</a>',
              },
            ],
          }),
        ],
      }),
    });
  });

  test("falls back to the core app's consoleUrlPattern before the default and fills ${account} from the stack", () => {
    const stack = cdk();
    const app = core({ consoleUrlPattern: 'https://bi.example.com/${account}/${region}/${id}' });
    const { ds, dash } = fixture(app, 'https://example.com/x', '${dashboard_self_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(app.consoleUrlPattern).toBe('https://bi.example.com/${account}/${region}/${id}');
    const adapter = new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
    }); // no prop: the app's pattern applies
    expect(adapter.consoleUrl).toBe('https://bi.example.com/123456789012/eu-west-1/dash');
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: Match.objectLike({
        Sheets: [
          Match.objectLike({
            TextBoxes: [
              {
                SheetTextBoxId: 't1',
                Content: 'https://bi.example.com/123456789012/eu-west-1/dash',
              },
            ],
          }),
        ],
      }),
    });
  });

  test("honors a custom console URL pattern over the app's and the default, and refuses one without ${id}", () => {
    const stack = cdk();
    const app = core({ consoleUrlPattern: 'https://ignored.example.com/${id}' });
    const { ds, dash } = fixture(app, 'https://example.com/x', '${dashboard_self_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    const adapter = new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      consoleUrlPattern: 'https://bi.example.com/dashboards/${id}',
    });
    expect(adapter.consoleUrl).toBe('https://bi.example.com/dashboards/dash');
    expect(
      () =>
        new QuickSightDashboard(stack, 'Bad', {
          source: dash as unknown as Dashboard,
          consoleUrlPattern: 'https://bi.example.com/',
        }),
    ).toThrow(/TestStack\/Bad: consoleUrlPattern must contain \$\{id\}/);
  });

  test('leaves parameter references in expressions alone', () => {
    const stack = cdk();
    const app = core();
    const ds = new StubResource(app, 'Sales', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'sales',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { AwsAccountId: '123456789012', DataSetId: 'sales' },
    });
    const dash = new StubResource(app, 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      dependencies: [ds],
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Name: 'Dash',
        Definition: {
          DataSetIdentifierDeclarations: [],
          Sheets: [],
          CalculatedFields: [
            { Name: 'r', DataSetIdentifier: 'Sales', Expression: 'ifelse(${Region} = "us", 1, 0)' },
          ],
        },
      },
    });
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    new QuickSightDashboard(stack, 'Dash', { source: dash as unknown as Dashboard });
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: Match.objectLike({
        CalculatedFields: [
          { Name: 'r', DataSetIdentifier: 'Sales', Expression: 'ifelse(${Region} = "us", 1, 0)' },
        ],
      }),
    });
  });

  test('refuses a source of another type', () => {
    const stack = cdk();
    const ds = new StubResource(core(), 'Sales', {
      resourceType: ResourceType.DATA_SET,
      resourceId: 'sales',
      cfnType: 'AWS::QuickSight::DataSet',
      properties: { AwsAccountId: '123456789012', DataSetId: 'sales' },
    }) as unknown as QuickSightResource;
    expect(() => new QuickSightDashboard(stack, 'Bad', { source: ds as Dashboard })).toThrow(
      /QuickSightDashboard adapts a Dashboard, got DataSet/,
    );
  });

  test('refuses a dashboard definition without Name', () => {
    const stack = cdk();
    const dash = new StubResource(core(), 'Dash', {
      resourceType: ResourceType.DASHBOARD,
      resourceId: 'dash',
      cfnType: 'AWS::QuickSight::Dashboard',
      properties: {
        AwsAccountId: '123456789012',
        DashboardId: 'dash',
        Definition: { DataSetIdentifierDeclarations: [], Sheets: [] },
      },
    });
    expect(
      () => new QuickSightDashboard(stack, 'Dash', { source: dash as unknown as Dashboard }),
    ).toThrow(/has no Name, which AWS::QuickSight::Dashboard requires/);
  });

  test('a leftover named like an Object.prototype member gets the generic hint', () => {
    const stack = cdk();
    const { ds, dash } = fixture(core(), '${constructor}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(
      () => new QuickSightDashboard(stack, 'Dash', { source: dash as unknown as Dashboard }),
    ).toThrow(/\$\{constructor\} \(pass placeholders\)/);
  });

  test('a bare placeholder key is not matched as a substring of unrelated text', () => {
    const stack = cdk();
    const { ds, dash } = fixture(core(), '${logo}', 'Company logo, a plain text box');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash', {
          source: dash as unknown as Dashboard,
          placeholders: { logo: 'https://example.com/logo.html' },
        }),
    ).not.toThrow();
  });

  test('a bare reserved placeholder key is refused like the ${name} spelling', () => {
    const stack = cdk();
    const { ds, dash } = fixture(core(), 'https://example.com/x');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash', {
          source: dash as unknown as Dashboard,
          placeholders: { katex_widget_url: 'https://example.com/widget.html' },
        }),
    ).toThrow(/placeholders may not name a reserved placeholder \(\$\{katex_widget_url\}\)/);
  });

  test('a value that names a reserved placeholder the adapter cannot fill fails synth', () => {
    const stack = cdk();
    const { ds, dash } = fixture(core(), '${logo_html_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    expect(
      () =>
        new QuickSightDashboard(stack, 'Dash', {
          source: dash as unknown as Dashboard,
          placeholders: { logo_html_url: '${katex_widget_url}/logo.html' },
        }),
    ).toThrow(/\$\{katex_widget_url\} \(pass staticAssets\)/);
  });

  test('a placeholder value that spells another placeholder is rendered as text', () => {
    const stack = cdk();
    const { ds, dash } = fixture(core(), '${logo_html_url}');
    new QuickSightDataSet(stack, 'Sales', { source: ds as unknown as DataSet });
    new QuickSightDashboard(stack, 'Dash', {
      source: dash as unknown as Dashboard,
      placeholders: { logo_html_url: 'https://example.com/${other_name}.html' },
    });
    Template.fromStack(stack).hasResourceProperties('AWS::QuickSight::Dashboard', {
      Definition: Match.objectLike({
        Sheets: [
          Match.objectLike({
            Visuals: [
              {
                CustomContentVisual: Match.objectLike({
                  ChartConfiguration: Match.objectLike({
                    ContentUrl: 'https://example.com/${other_name}.html',
                  }),
                }),
              },
            ],
          }),
        ],
      }),
    });
  });
});
