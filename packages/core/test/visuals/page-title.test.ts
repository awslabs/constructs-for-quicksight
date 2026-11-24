// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsPageTitle } from '../../src/visuals/insight';

const ctx = { sheetId: 's', containerWidthPx: 1920 };

test('renders the underlined bold centered narrative with the default 54.88px size', () => {
  expect(
    new QsPageTitle({ text: 'Sales & Returns', datasetId: 'DS', visualId: 't1' }).toVisual(ctx),
  ).toEqual({
    insightVisual: {
      visualId: 't1',
      title: { visibility: 'HIDDEN' },
      subtitle: { visibility: 'HIDDEN' },
      insightConfiguration: {
        computations: [],
        customNarrative: {
          narrative:
            '<narrative>\n  <block align="center">\n    <inline font-size="54.88px">\n      <b>\n        <u>Sales &amp; Returns</u>\n      </b>\n    </inline>\n  </block>\n</narrative>',
        },
      },
      actions: [],
      dataSetIdentifier: 'DS',
    },
  });
});
