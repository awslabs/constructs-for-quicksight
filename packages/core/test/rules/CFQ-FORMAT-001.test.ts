// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CFQ_FORMAT_001 } from '../../src/rules/format/CFQ-FORMAT-001';
import { ctx, dashboard, sheet, tableVisual } from './fixtures';

const run = (visuals: unknown[], textBoxes?: unknown[]) =>
  CFQ_FORMAT_001.check(ctx(dashboard({ sheets: [sheet({ visuals, textBoxes })] })));

describe('CFQ-FORMAT-001 rich text XML', () => {
  test('must-flag: a visual title with a bare ampersand', () => {
    const title = '<visual-title>Units & Revenue</visual-title>';
    expect(run([tableVisual({ title })])).toEqual([
      expect.objectContaining({
        path: '/Sheets/0/Visuals/0/TableVisual/Title/FormatText/RichText',
        message: 'rich text is not well-formed XML: bare & at offset 20; write &amp;',
      }),
    ]);
  });
  test('must-flag: a text box and an insight narrative', () => {
    const insight = {
      InsightVisual: {
        VisualId: 'i1',
        DataSetIdentifier: 'Orders',
        InsightConfiguration: {
          CustomNarrative: { Narrative: '<narrative>a < b</narrative>' },
        },
      },
    };
    const f = run([insight], [{ SheetTextBoxId: 'tb', Content: '<text>open' }]);
    expect(f.map((x) => x.path)).toEqual([
      '/Sheets/0/Visuals/0/InsightVisual/InsightConfiguration/CustomNarrative/Narrative',
      '/Sheets/0/TextBoxes/0/Content',
    ]);
  });
  test('must-not-flag: escaped text in title, subtitle and text box', () => {
    const visual = tableVisual({
      title: '<visual-title>Units &amp; Revenue</visual-title>',
      subtitle: '<visual-subtitle>&lt;2026&gt;</visual-subtitle>',
    });
    const f = run([visual], [{ SheetTextBoxId: 'tb', Content: '<text>ok</text>' }]);
    expect(f).toEqual([]);
  });
  test('must-not-flag: a PlainText title is not XML', () => {
    const v = tableVisual();
    v.TableVisual.Title = { FormatText: { PlainText: 'Units & Revenue' } };
    expect(run([v])).toEqual([]);
  });
  test('must-flag: a closing tag with text between its name and the bracket', () => {
    const title = '<text><b>x</b junk></text>';
    expect(run([tableVisual({ title })])).toEqual([
      expect.objectContaining({
        message: 'rich text is not well-formed XML: closing tag </b> is malformed at offset 14',
      }),
    ]);
  });
  test('must-flag: an entity or a CDATA section outside the root element', () => {
    const titles = ['&amp;<text>x</text>', '<text>x</text>&amp;', '<text>x</text><![CDATA[x]]>'];
    for (const title of titles) {
      expect(run([tableVisual({ title })])).toHaveLength(1);
    }
  });
  test('a 5,000-character tag name is quoted cut in the message', () => {
    const name = 'a'.repeat(5000);
    const f = run([tableVisual({ title: `<${name}>open` })]);
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('...');
    expect(f[0].message).not.toContain('a'.repeat(201));
    expect(f[0].message.length).toBeLessThan(300);
  });
  test('a 5,000-character closing tag name is quoted cut in the message', () => {
    const name = 'b'.repeat(5000);
    const f = run([tableVisual({ title: `<text></${name}></text>` })]);
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toContain('b'.repeat(201));
    expect(f[0].message.length).toBeLessThan(300);
  });
});
