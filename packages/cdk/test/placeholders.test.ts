// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CdkConstants } from '../src/constants';
import { Placeholders } from '../src/placeholders';

const {
  KATEX_WIDGET_URL_PLACEHOLDER,
  LINEAGE_VIEWER_URL_PLACEHOLDER,
  FORMULAS_BASE_URL_PLACEHOLDER,
  DASHBOARD_SELF_URL_PLACEHOLDER,
} = CdkConstants;
const RESERVED = [
  KATEX_WIDGET_URL_PLACEHOLDER,
  LINEAGE_VIEWER_URL_PLACEHOLDER,
  FORMULAS_BASE_URL_PLACEHOLDER,
  DASHBOARD_SELF_URL_PLACEHOLDER,
];
const CDN = 'https://d111111abcdef8.cloudfront.net';

interface Visual {
  CustomContentVisual: { ChartConfiguration: { ContentUrl: string } };
}

const definition = {
  Sheets: [
    {
      SheetId: 's1',
      Visuals: [
        {
          CustomContentVisual: {
            VisualId: 'v1',
            ChartConfiguration: {
              ContentUrl: '${katex_widget_url}?table=../formulas/sales-0123456789ab.json&bg=%23000',
              ContentType: 'OTHER_EMBEDDED_CONTENT',
            },
          },
        },
        {
          CustomContentVisual: {
            VisualId: 'v2',
            ChartConfiguration: { ContentUrl: '${logo_html_url}' },
          },
        },
        {
          CustomContentVisual: {
            VisualId: 'v3',
            ChartConfiguration: { ContentUrl: '${lineage_viewer_url}#v=1&l=eJw' },
          },
        },
        {
          CustomContentVisual: {
            VisualId: 'v4',
            ChartConfiguration: { ContentUrl: '${formulas_base_url}sales-0123456789ab.json' },
          },
        },
      ],
      TextBoxes: [
        {
          SheetTextBoxId: 't1',
          Content: '<text-box><a href="${dashboard_self_url}/sheets/s2">View</a></text-box>',
        },
      ],
    },
  ],
  CalculatedFields: [
    { Name: 'r', DataSetIdentifier: 'd', Expression: 'ifelse(${Region} = "us", 1, 0)' },
  ],
};

test('replaces the reserved placeholders and a caller placeholder in ContentUrl and Content only', () => {
  const out = Placeholders.substitute(definition, {
    [KATEX_WIDGET_URL_PLACEHOLDER]: `${CDN}/static/katex-0123456789ab.html`,
    [LINEAGE_VIEWER_URL_PLACEHOLDER]: `${CDN}/static/lineage-ba9876543210.html`,
    [FORMULAS_BASE_URL_PLACEHOLDER]: `${CDN}/formulas/`,
    '${logo_html_url}': 'https://example.com/logo.html',
    [DASHBOARD_SELF_URL_PLACEHOLDER]:
      'https://us-east-1.quicksight.aws.amazon.com/sn/dashboards/dash',
  });
  const urls = out.Sheets[0].Visuals.map(
    (v: Visual) => v.CustomContentVisual.ChartConfiguration.ContentUrl,
  );
  expect(urls).toEqual([
    `${CDN}/static/katex-0123456789ab.html?table=../formulas/sales-0123456789ab.json&bg=%23000`,
    'https://example.com/logo.html',
    `${CDN}/static/lineage-ba9876543210.html#v=1&l=eJw`,
    `${CDN}/formulas/sales-0123456789ab.json`,
  ]);
  expect(out.Sheets[0].TextBoxes[0].Content).toBe(
    '<text-box><a href="https://us-east-1.quicksight.aws.amazon.com/sn/dashboards/dash/sheets/s2">View</a></text-box>',
  );
  expect(out.CalculatedFields[0].Expression).toBe('ifelse(${Region} = "us", 1, 0)');
  expect(definition.Sheets[0].Visuals[1].CustomContentVisual.ChartConfiguration.ContentUrl).toBe(
    '${logo_html_url}',
  ); // input untouched
});

test('reports the JSON path of every placeholder left after substitution, caller names included', () => {
  const out = Placeholders.substitute(definition, {
    [DASHBOARD_SELF_URL_PLACEHOLDER]: 'https://example.com/d',
  });
  expect(Placeholders.findRemaining(out, RESERVED)).toEqual([
    'Sheets[0].Visuals[0].CustomContentVisual.ChartConfiguration.ContentUrl: ${katex_widget_url}',
    'Sheets[0].Visuals[1].CustomContentVisual.ChartConfiguration.ContentUrl: ${logo_html_url}',
    'Sheets[0].Visuals[2].CustomContentVisual.ChartConfiguration.ContentUrl: ${lineage_viewer_url}',
    'Sheets[0].Visuals[3].CustomContentVisual.ChartConfiguration.ContentUrl: ${formulas_base_url}',
  ]);
});

test('a reserved placeholder in an unexpected key is still reported', () => {
  const out = { Name: 'see ${katex_widget_url}' };
  expect(Placeholders.findRemaining(out, [KATEX_WIDGET_URL_PLACEHOLDER])).toEqual([
    'Name: ${katex_widget_url}',
  ]);
});

test('parameter references are not placeholders', () => {
  expect(Placeholders.findRemaining(definition, RESERVED).some((p) => p.includes('Region'))).toBe(
    false,
  );
  expect(Placeholders.findRemaining({ Name: 'see ${other}' }, RESERVED)).toEqual([]); // an unknown name outside ContentUrl/Content is not reported
});

describe('one-pass substitution', () => {
  test('a value that spells another placeholder is not substituted again', () => {
    const out = Placeholders.substitute(
      { Content: 'a=${a} b=${b}' },
      { a: '${katex_widget}', b: 'plain', katex_widget: 'WIDGET' },
    );
    expect(out.Content).toBe('a=${katex_widget} b=plain');
  });

  test('a value may name a reserved placeholder, which is expanded once in the value', () => {
    const out = Placeholders.substitute(
      { ContentUrl: '${logo_html_url}' },
      { logo_html_url: '${katex_widget_url}/logo', [KATEX_WIDGET_URL_PLACEHOLDER]: CDN },
    );
    expect(out.ContentUrl).toBe(`${CDN}/logo`);
  });

  test('an unregistered ${name} stays as text', () => {
    expect(Placeholders.substitute({ Content: 'x ${other} y' }, { a: '1' }).Content).toBe(
      'x ${other} y',
    );
  });

  test('keys may be bare names or the full ${name} literal', () => {
    const out = Placeholders.substitute({ Content: '${a} ${b}' }, { a: '1', '${b}': '2' });
    expect(out.Content).toBe('1 2');
  });

  test('a key that is not a placeholder name is refused by name', () => {
    expect(() => Placeholders.substitute({ Content: 'x' }, { 'bad key': 'v' })).toThrow(
      /"bad key".*must match/,
    );
    expect(() => Placeholders.substitute({ Content: 'x' }, { '${Bad}': 'v' })).toThrow(
      /must match/,
    );
  });
});

describe('findRemaining scope', () => {
  test('a CloudFormation ${AWS::Region} inside a Fn::Sub body is not a leftover', () => {
    const props = { Content: { 'Fn::Sub': 'arn:aws:quicksight:${AWS::Region}:x' } };
    expect(Placeholders.findRemaining(props, RESERVED)).toEqual([]);
  });

  test('a capitalized parameter reference in a Content value is not a leftover', () => {
    expect(Placeholders.findRemaining({ Content: 'region ${Region}' }, RESERVED)).toEqual([]);
  });

  test('a registered name left in Content is reported', () => {
    expect(Placeholders.findRemaining({ Content: 'x ${logo}' }, [...RESERVED, '${logo}'])).toEqual([
      'Content: ${logo}',
    ]);
  });
});
