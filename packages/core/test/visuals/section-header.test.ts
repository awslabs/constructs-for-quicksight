// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsSectionHeader } from '../../src/visuals/insight';

const ctx = { sheetId: 's', containerWidthPx: 1920 };

test('renders a bold centered narrative at 22.4px by default', () => {
  const v = new QsSectionHeader({ text: 'Trends', datasetId: 'DS', visualId: 'h1' }).toVisual(ctx);
  expect(v.insightVisual!.insightConfiguration!.customNarrative!.narrative).toBe(
    '<narrative>\n  <block align="center">\n    <inline font-size="22.4px">\n      <b>Trends</b>\n    </inline>\n  </block>\n</narrative>',
  );
  const sized = new QsSectionHeader({
    text: 'x',
    datasetId: 'DS',
    fontSize: '30px',
    visualId: 'h2',
  }).toVisual(ctx);
  expect(sized.insightVisual!.insightConfiguration!.customNarrative!.narrative).toContain(
    'font-size="30px"',
  );
});
