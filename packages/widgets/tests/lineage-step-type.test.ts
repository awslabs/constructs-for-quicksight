// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { FormulaLayer } from '@cfq/core';
import { VIEWER_LAYER } from '../src';
import type { PipelineStep } from '../src';

/**
 * PipelineStep.layer is typed over the enum and its wire values, so VIEWER_LAYER can be indexed by
 * it directly and a string outside the enum is refused when the code is compiled, not drawn gray
 * at run time. The `@ts-expect-error` line is the compile-time half: `yarn lint` (tsc over tests)
 * fails when that assignment stops being an error.
 */
describe('PipelineStep.layer', () => {
  test('takes a wire value or an enum member, and indexes VIEWER_LAYER without a cast', () => {
    const wire: PipelineStep = { layer: 'source', label: 'orders', sub: 'sales' };
    const member: PipelineStep = { layer: FormulaLayer.SPICE, label: 'orders', sub: '5 cols' };
    expect(VIEWER_LAYER[wire.layer]).toBe('redshift');
    expect(VIEWER_LAYER[member.layer]).toBe('spice');
  });

  test("refuses the viewer's own fill key as a step layer when compiled", () => {
    // @ts-expect-error "redshift" is the viewer's fill key, not a layer wire value
    const stray: PipelineStep = { layer: 'redshift', label: 'orders', sub: 'sales' };
    expect(stray.layer).toBe('redshift');
  });
});
