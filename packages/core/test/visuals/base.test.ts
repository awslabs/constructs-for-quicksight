// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { ColumnType, DataRole } from '../../src/builders/field-ref';
import { UnplacedVisualError, VisualPlacementError } from '../../src/errors';
import { NumberFormatConfiguration, Visibility, Visual } from '../../src/generated';
import {
  QsVisual,
  SheetContext,
  TooltipFieldSpec,
  columnId,
  dimensionField,
  escAttr,
  escTitle,
  idAfterPlacement,
  measureField,
  numericTail,
  subtitleProp,
  titleProp,
  tooltipItem,
} from '../../src/visuals/base';

class Probe extends QsVisual {
  public constructor(id?: string, fieldNames: string[] = ['x']) {
    super('DS', 'Probe', fieldNames, id);
  }

  public toVisual(_ctx: SheetContext): Visual {
    return {};
  }

  /** The protected check, reachable for the message test below. */
  public check(role: string, name: string, title?: string, hint?: string): void {
    this.requireWellColumn(role, name, title, hint);
  }
}

/** A subclass that reports its own key, the shape QsFormulaTable has: placeOn and idAfterPlacement must both hash this key. */
class KeyedProbe extends Probe {
  public override get stableKey(): string {
    return 'my-formula';
  }
}

/** A subclass whose id getter fails for a reason other than being unplaced: idAfterPlacement must not read that as "derived". */
class BrokenProbe extends Probe {
  public override get visualId(): string {
    throw new RangeError('the id is unreadable for another reason');
  }
}

const DECIMAL_FMT: NumberFormatConfiguration = {
  formatConfiguration: {
    numberDisplayFormatConfiguration: { decimalPlacesConfiguration: { decimalPlaces: 2 } },
  },
};

// The key's separators, named in words: the serialization is pinned this way, never as a backslash-u escape.
const UNIT_SEPARATOR = String.fromCharCode(31); // ASCII unit separator, between the key's parts
const RECORD_SEPARATOR = String.fromCharCode(30); // ASCII record separator, between field names

test('escTitle escapes text and escAttr also escapes quotes', () => {
  expect(escTitle('A & B <c>')).toBe('A &amp; B &lt;c&gt;');
  expect(escAttr('https://x.example/?a=1&b="2"')).toBe(
    'https://x.example/?a=1&amp;b=&quot;2&quot;',
  );
  expect(escAttr("it's")).toBe("it's");
});

test('numericTail returns the trailing digits of an explicit id or the whole id', () => {
  expect(numericTail('tbl-0007')).toBe('0007');
  expect(numericTail('custom-id')).toBe('custom-id');
  const derived = QsVisual.deriveId('sheet-1', 'Probe', 'DS', ['x'], 0);
  expect(numericTail(derived)).toBe(derived); // a derived id has no dash and no numeric tail
});

test('a derived id is 12 hex of sha256 over the sheet id, the stable key and the same-key ordinal, fixed at placement; an explicit id wins', () => {
  const p = new Probe();
  expect(() => p.visualId).toThrow(UnplacedVisualError);
  expect(() => p.visualId).toThrow(/placed on a sheet/);
  expect(p.placement).toBeUndefined();
  p.placeOn('sheet-1');
  const key = ['Probe', 'DS', ['x'].join(RECORD_SEPARATOR)].join(UNIT_SEPARATOR); // parts by unit separator, field names by record separator
  const expected = createHash('sha256').update(`sheet-1/${key}/0`).digest('hex').slice(0, 12);
  expect(p.stableKey).toBe(key);
  expect(p.placement).toEqual({ sheetId: 'sheet-1', ordinal: 0 });
  expect(p.visualId).toBe(expected);
  expect(p.visualId).toMatch(/^[0-9a-f]{12}$/);
  expect(QsVisual.deriveId('sheet-1', 'Probe', 'DS', ['x'], 0)).toBe(expected);
  expect(new Probe(undefined, ['x', 'y']).stableKey).toBe(
    ['Probe', 'DS', ['x', 'y'].join(RECORD_SEPARATOR)].join(UNIT_SEPARATOR),
  ); // two field names: one record separator between them, none at the ends
  p.placeOn('sheet-1'); // the same sheet id and ordinal again is a no-op
  expect(p.visualId).toBe(expected);
  expect(() => p.placeOn('sheet-1', 3)).toThrow(VisualPlacementError); // another ordinal is a refusal: a visual sits at one ordinal, so the sheet's count cannot drift
  expect(() => p.placeOn('sheet-2')).toThrow(/already placed on sheet 'sheet-1'/); // another sheet is a refusal, with the same error class
  expect(() => p.placeOn('sheet-2')).toThrow(VisualPlacementError);
  const q = new Probe();
  q.placeOn('sheet-1', 1); // the next same-key sibling on the same sheet
  expect(q.visualId).toBe(QsVisual.deriveId('sheet-1', 'Probe', 'DS', ['x'], 1));
  expect(q.visualId).not.toBe(expected);
  const r = new Probe();
  r.placeOn('sheet-2');
  expect(r.visualId).not.toBe(expected); // the sheet id is part of the hash
  const twin = new Probe();
  twin.placeOn('sheet-1'); // placeOn throws nothing about duplicates: a second hand-placed ordinal 0 gets p's id, and the sheet that takes it refuses
  expect(twin.visualId).toBe(expected);
  expect(QsVisual.deriveId('sheet-1', 'QsPageTitle', 'DS', [], 0)).toBe(
    createHash('sha256').update('sheet-1//0').digest('hex').slice(0, 12),
  ); // the empty key of a content visual
  expect(QsVisual.deriveIdForKey('sheet-1', key, 0)).toBe(expected); // deriveIdForKey is the primitive: deriveId builds the key and delegates, and placeOn hashes this.stableKey through it
  expect(new Probe('mine').visualId).toBe('mine'); // readable before placement
  expect(new Probe().stableKey).toBe(key); // the key is readable before placement, unlike the derived id
});

test('subtitleProp is the visible empty slot without text and carries plain text with it', () => {
  expect(subtitleProp()).toEqual({ visibility: 'VISIBLE' });
  expect(subtitleProp('weekly')).toEqual({
    visibility: 'VISIBLE',
    formatText: { plainText: 'weekly' },
  });
});

test('titleProp renders the centered rich text, underlined on request', () => {
  expect(titleProp('Spend')).toEqual({
    visibility: 'VISIBLE',
    formatText: {
      richText: '<visual-title>\n  <block align="center">\n    Spend\n  </block>\n</visual-title>',
    },
  });
  expect(titleProp('Spend', Visibility.VISIBLE, true).formatText!.richText).toContain(
    '<u>Spend</u>',
  );
});

test('measureField builds numerical and categorical measures and refuses a non-format in fmt', () => {
  expect(
    measureField(
      'DS',
      {
        column: 'cost',
        agg: 'SUM',
        colType: ColumnType.DECIMAL,
        dataRole: DataRole.MEASURE,
        datasetSource: 'DS',
      },
      'cost.val.1',
    ),
  ).toEqual({
    numericalMeasureField: {
      fieldId: 'cost.val.1',
      column: columnId('DS', 'cost'),
      aggregationFunction: { simpleNumericalAggregation: 'SUM' },
    },
  });
  expect(
    measureField(
      'DS',
      {
        column: 'roas',
        agg: '',
        colType: ColumnType.DECIMAL,
        dataRole: DataRole.MEASURE,
        datasetSource: 'DS',
      },
      'r.val.1',
    ).numericalMeasureField!.aggregationFunction,
  ).toBeUndefined();
  expect(
    measureField(
      'DS',
      {
        column: 'sku',
        agg: 'DISTINCT_COUNT',
        categorical: true,
        colType: ColumnType.STRING,
        dataRole: DataRole.DIMENSION,
        datasetSource: 'DS',
      },
      's.val.1',
    ),
  ).toEqual({
    categoricalMeasureField: {
      fieldId: 's.val.1',
      column: columnId('DS', 'sku'),
      aggregationFunction: 'DISTINCT_COUNT',
    },
  });
  expect(() =>
    measureField(
      'DS',
      {
        column: 'x',
        agg: 'SUM',
        fmt: { bogus: 1 } as unknown as NumberFormatConfiguration,
        colType: ColumnType.DECIMAL,
        dataRole: DataRole.MEASURE,
        datasetSource: 'DS',
      },
      'x',
    ),
  ).toThrow(/must be a NumberFormatConfiguration/);
});

test('dimensionField picks the field kind from the column type', () => {
  expect(dimensionField('DS', 'date', ColumnType.DATETIME, 'date.cat.1', 'WEEK')).toEqual({
    dateDimensionField: {
      fieldId: 'date.cat.1',
      column: columnId('DS', 'date'),
      dateGranularity: 'WEEK',
      hierarchyId: 'date',
    },
  });
  expect(dimensionField('DS', 'units', ColumnType.INTEGER, 'u.grp.1')).toEqual({
    numericalDimensionField: { fieldId: 'u.grp.1', column: columnId('DS', 'units') },
  });
  expect(dimensionField('DS', 'brand', ColumnType.STRING, 'b.grp.1')).toEqual({
    categoricalDimensionField: { fieldId: 'b.grp.1', column: columnId('DS', 'brand') },
  });
});

test('tooltipItem defaults visibility and refuses unknown keys', () => {
  expect(tooltipItem({ fieldId: 'cost' }, 'cost.val.1')).toEqual({
    fieldTooltipItem: { fieldId: 'cost.val.1', visibility: 'VISIBLE' },
  });
  expect(() =>
    tooltipItem({ fieldId: 'cost', labell: 'x' } as unknown as TooltipFieldSpec, 'cost.val.1'),
  ).toThrow(/unsupported keys \["labell"\]/);
});

test('requireWellColumn names the visual by kind and title and appends the hint after a semicolon; without them it is the plain shape', () => {
  const p = new Probe(undefined, ['x', 'y']);
  expect(() =>
    p.check('sortBy', 'z', 'Spend', 'sort by any other dataset column with sortColumn and sortAgg'),
  ).toThrow(
    /^Probe 'Spend': sortBy 'z' is not in the field wells \["x","y"\]; sort by any other dataset column with sortColumn and sortAgg$/,
  );
  expect(() => p.check('tooltip field', 'z', 'Spend')).toThrow(
    /^Probe 'Spend': tooltip field 'z' is not in the field wells \["x","y"\]$/,
  ); // a title and no hint: no trailing semicolon
  expect(() => p.check('sortBy', 'z')).toThrow(
    /^Probe: sortBy 'z' is not in the field wells \["x","y"\]$/,
  ); // a two-argument call still works: title and hint are optional trailing parameters
  expect(() => p.check('sortBy', 'x', 'Spend')).not.toThrow();
});

const CAT = {
  column: 'sku',
  categorical: true,
  colType: ColumnType.STRING,
  dataRole: DataRole.DIMENSION,
  datasetSource: 'DS',
};
const NUM = {
  column: 'cost',
  colType: ColumnType.DECIMAL,
  dataRole: DataRole.MEASURE,
  datasetSource: 'DS',
};

test('measureField checks the aggregation against the generated enum of its path and reads a categorical empty agg as no aggregation', () => {
  // FieldAgg is a public struct a caller can build by hand in any language; the enum casts alone let these through to deploy.
  expect(
    measureField('DS', { ...CAT, agg: '' }, 's.val.1').categoricalMeasureField!.aggregationFunction,
  ).toBeUndefined();
  expect(() => measureField('DS', { ...CAT, agg: 'SUM' }, 's.val.1')).toThrow(
    /^Field 's\.val\.1': categorical aggregation 'SUM' is not one of \["COUNT","DISTINCT_COUNT"\]$/,
  );
  expect(() => measureField('DS', { ...CAT, agg: 'SUM' }, 's.val.1')).toThrow(Error);
  expect(() => measureField('DS', { ...NUM, agg: 'TOTAL' }, 'c.val.1')).toThrow(
    /^Field 'c\.val\.1': numerical aggregation 'TOTAL' is not one of \["SUM","AVERAGE",/,
  );
  expect(() => measureField('DS', { ...NUM, agg: 'sum' }, 'c.val.1')).toThrow(
    /'sum' is not one of/,
  ); // the service's spelling is upper case
  expect(
    measureField('DS', { ...NUM, agg: 'MEDIAN' }, 'c.val.1').numericalMeasureField!
      .aggregationFunction,
  ).toEqual({ simpleNumericalAggregation: 'MEDIAN' }); // every generated value passes, the last one included
});

test('dimensionField refuses a granularity outside the generated TimeGranularity values on a date column', () => {
  expect(() => dimensionField('DS', 'date', ColumnType.DATETIME, 'd.cat.1', 'WEEKLY')).toThrow(
    /^Field 'd\.cat\.1': date granularity 'WEEKLY' is not one of \["YEAR","QUARTER","MONTH","WEEK","DAY",/,
  );
  expect(() => dimensionField('DS', 'date', ColumnType.DATETIME, 'd.cat.1', 'WEEKLY')).toThrow(
    Error,
  );
  expect(
    dimensionField('DS', 'date', ColumnType.DATETIME, 'd.cat.1', 'MONTH').dateDimensionField!
      .dateGranularity,
  ).toBe('MONTH');
  // The other column types do not read the granularity, so a stray value there is not a refusal.
  expect(() => dimensionField('DS', 'brand', ColumnType.STRING, 'b.grp.1', 'WEEKLY')).not.toThrow();
});

test('stringFormat carries a real number format as the categorical measure numeric format', () => {
  expect(
    measureField('DS', { ...CAT, agg: 'COUNT', fmt: DECIMAL_FMT }, 's.val.1')
      .categoricalMeasureField!.formatConfiguration,
  ).toEqual({ numericFormatConfiguration: DECIMAL_FMT.formatConfiguration });
  expect(
    measureField('DS', { ...NUM, agg: 'SUM', fmt: DECIMAL_FMT }, 'c.val.1').numericalMeasureField!
      .formatConfiguration,
  ).toEqual(DECIMAL_FMT);
});

test('placeOn refuses an ordinal that is not a non-negative integer, before any placement check', () => {
  const p = new Probe();
  for (const bad of [NaN, -1, 1.5, Infinity]) {
    expect(() => p.placeOn('s', bad)).toThrow(
      /^Probe: placeOn ordinal must be a non-negative integer/,
    );
    expect(() => p.placeOn('s', bad)).not.toThrow(VisualPlacementError);
  }
  // Twice with NaN: both calls are the same plain refusal, never the placement error about a second, different placement.
  expect(() => p.placeOn('s', NaN)).toThrow(/must be a non-negative integer/);
  expect(() => p.placeOn('s', NaN)).toThrow(/must be a non-negative integer/);
  expect(p.placement).toBeUndefined(); // a refused call records nothing
  p.placeOn('s', 2);
  expect(p.placement).toEqual({ sheetId: 's', ordinal: 2 });
  // A placed visual refuses a bad ordinal the same way: the integer check comes first.
  expect(() => p.placeOn('s', NaN)).toThrow(/must be a non-negative integer/);
  expect(() => p.placeOn('s', 3)).toThrow(VisualPlacementError);
});

test('an explicit empty visualId is refused by the constructor', () => {
  expect(() => new Probe('')).toThrow(/^Probe: an explicit visualId may not be empty/);
  expect(new Probe('v-1').visualId).toBe('v-1');
  expect(() => new Probe(undefined).visualId).toThrow(UnplacedVisualError); // undefined still means "derive it"
});

test('idAfterPlacement reads the id placeOn will fix, follows an overridden stableKey and rethrows any other error', () => {
  const v = new Probe();
  const planned = idAfterPlacement(v, 's', 2);
  expect(() => v.visualId).toThrow(UnplacedVisualError); // reading it placed nothing
  expect(v.placement).toBeUndefined();
  v.placeOn('s', 2);
  expect(v.visualId).toBe(planned);
  expect(idAfterPlacement(v, 'other', 9)).toBe(planned); // once placed, the fixed id, whatever is asked
  expect(idAfterPlacement(new Probe('mine'), 's', 0)).toBe('mine'); // an explicit id wins
  const k = new KeyedProbe();
  expect(idAfterPlacement(k, 's', 1)).toBe(QsVisual.deriveIdForKey('s', 'my-formula', 1));
  k.placeOn('s', 1);
  expect(k.visualId).toBe(QsVisual.deriveIdForKey('s', 'my-formula', 1)); // placeOn hashes the same overridden key
  expect(() => idAfterPlacement(new BrokenProbe(), 's', 0)).toThrow(RangeError);
  expect(() => idAfterPlacement(new BrokenProbe(), 's', 0)).toThrow(
    /unreadable for another reason/,
  );
});

test('sized() needs a readable id: it throws before placement and carries the hints after', () => {
  const p = new Probe();
  expect(() => p.sized(4, 6)).toThrow(UnplacedVisualError);
  p.placeOn('s');
  expect(p.sized(4, 6)).toEqual({ elementId: p.visualId, isTextBox: false, width: 4, height: 6 });
  expect(new Probe('v-2').sized()).toEqual({
    elementId: 'v-2',
    isTextBox: false,
    width: undefined,
    height: undefined,
  });
});
