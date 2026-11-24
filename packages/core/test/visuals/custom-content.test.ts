// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { QsVisual, SheetContext } from '../../src/visuals/base';
import { QsCustomContent } from '../../src/visuals/other';

const ctx: SheetContext = { sheetId: 'sheet-1', containerWidthPx: 1920 };

test('renders a hidden-title embedded content visual with the id derived at placement', () => {
  const v = new QsCustomContent({ url: '${logo_html_url}', datasetId: 'DS' });
  v.placeOn('sheet-1');
  expect(v.stableKey).toBe(''); // a content visual has the empty key; siblings differ by ordinal
  expect(v.toVisual(ctx)).toEqual({
    customContentVisual: {
      visualId: QsVisual.deriveId('sheet-1', 'QsCustomContent', 'DS', [], 0),
      title: { visibility: 'HIDDEN' },
      subtitle: { visibility: 'HIDDEN' },
      chartConfiguration: { contentUrl: '${logo_html_url}', contentType: 'OTHER_EMBEDDED_CONTENT' },
      actions: [],
      dataSetIdentifier: 'DS',
    },
  });
});
