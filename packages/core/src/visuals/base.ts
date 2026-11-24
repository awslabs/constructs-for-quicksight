// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { ColumnType, FieldAgg } from '../builders/field-ref';
import { UnplacedVisualError, VisualPlacementError } from '../errors';
import {
  CategoricalAggregationFunction,
  ColumnIdentifier,
  DimensionField,
  MeasureField,
  NumberFormatConfiguration,
  SimpleNumericalAggregationFunction,
  StringFormatConfiguration,
  TimeGranularity,
  TooltipItem,
  TooltipTarget,
  Visibility,
  Visual,
  VisualSubtitleLabelOptions,
  VisualTitleLabelOptions,
} from '../generated';

/** What a sheet tells a visual while rendering it. */
export interface SheetContext {
  readonly sheetId: string;
  /** Usable pixel width of the grid cell the visual occupies; QsTable spreads auto column widths over it. */
  readonly containerWidthPx: number;
}

/** Anything a sheet can place: it renders one generated Visual. */
export interface IVisual {
  readonly visualId: string;
  readonly datasetId: string;
  toVisual(ctx: SheetContext): Visual;
}

/** Where placeOn put a visual: the sheet id and the ordinal among its same-key siblings there. */
export interface VisualPlacement {
  readonly sheetId: string;
  readonly ordinal: number;
}

/** A layout reference with optional width (grid columns) and height (grid rows) hints. */
export interface SizedRef {
  readonly elementId: string;
  readonly isTextBox: boolean;
  readonly width?: number;
  readonly height?: number;
}

/** A sheet text box: the generated SheetTextBox shape, used before the sheet exists. */
export interface TextBoxRef {
  readonly sheetTextBoxId: string;
  readonly content: string;
}

export function sizedTextBox(tb: TextBoxRef, width?: number, height?: number): SizedRef {
  return { elementId: tb.sheetTextBoxId, isTextBox: true, width, height };
}

/** Escape a title for QuickSight rich-text XML (text content). */
export function escTitle(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Escape a double-quoted attribute value such as an href; a URL's `&` would otherwise start an entity. */
export function escAttr(s: string): string {
  return escTitle(s).replace(/"/g, '&quot;');
}

/**
 * The trailing digits of an explicit id (`tbl-0007` gives `0007`), else the whole id (a derived 12-hex id has no dash):
 * short stable field-id suffixes.
 */
export function numericTail(visualId: string): string {
  const m = /^(.*)-(\d+)$/.exec(visualId);
  return m ? m[2] : visualId;
}

export function columnId(datasetId: string, name: string): ColumnIdentifier {
  return { dataSetIdentifier: datasetId, columnName: name };
}

function isNumberFormat(fmt: unknown): fmt is NumberFormatConfiguration {
  return (
    typeof fmt === 'object' &&
    fmt !== null &&
    'formatConfiguration' in (fmt as object) &&
    Object.keys(fmt as object).length === 1
  );
}

/** A measure's format slot: a complete NumberFormatConfiguration or nothing. Anything else is refused, because a wrong shape serializes to an empty FormatConfiguration. */
export function numericFormat(
  fmt?: NumberFormatConfiguration,
): NumberFormatConfiguration | undefined {
  if (fmt === undefined) {
    return undefined;
  }
  if (!isNumberFormat(fmt)) {
    throw new Error(
      `A measure field format must be a NumberFormatConfiguration (see Formats), not ${JSON.stringify(fmt)}`,
    );
  }
  return fmt;
}

/** A categorical measure's slot takes a StringFormatConfiguration; a number format is carried as its numeric format, because a COUNT is a number. */
export function stringFormat(
  fmt?: NumberFormatConfiguration,
): StringFormatConfiguration | undefined {
  const n = numericFormat(fmt);
  return n ? { numericFormatConfiguration: n.formatConfiguration } : undefined;
}

const PIXEL_LENGTH = /^\d+(\.\d+)?px$/; // a pixel length such as 120px or 1.5px

/**
 * A width the service takes as a pixel length. Anything else ('120' with no unit, '' or '12em') passes synth and is rejected at
 * deploy, so it is refused here. `where` names the visual and `what` the member that carried the value.
 */
export function requirePixelLength(where: string, what: string, value: string): void {
  if (!PIXEL_LENGTH.test(value)) {
    throw new Error(
      `${where}: ${what} '${value}' must be a string of pixels such as '120px' or '1.5px'.`,
    );
  }
}

export function subtitleProp(text?: string): VisualSubtitleLabelOptions {
  return text === undefined
    ? { visibility: Visibility.VISIBLE }
    : { visibility: Visibility.VISIBLE, formatText: { plainText: text } };
}

export function titleProp(
  title: string,
  visibility: Visibility = Visibility.VISIBLE,
  underline: boolean = false,
): VisualTitleLabelOptions {
  const inner = underline ? `<u>${escTitle(title)}</u>` : escTitle(title);
  return {
    visibility,
    formatText: {
      richText: `<visual-title>\n  <block align="center">\n    ${inner}\n  </block>\n</visual-title>`,
    },
  };
}

/**
 * `value` checked against the generated enum's values, so a FieldAgg built by hand in any jsii language (the struct is public
 * and FieldRef is one way to make one, not the only way) cannot carry an aggregation or a granularity the service refuses at
 * deploy after a synth that succeeded; the same refusal shape as numericFormat's. '' is admitted only where the caller maps it
 * to "no aggregation".
 */
function enumValue<E extends string>(
  what: string,
  fieldId: string,
  value: string,
  values: readonly E[],
): E {
  if (!(values as readonly string[]).includes(value)) {
    throw new Error(
      `Field '${fieldId}': ${what} '${value}' is not one of ${JSON.stringify(values)}`,
    );
  }
  return value as E;
}

/**
 * A measure's aggregation is checked against the generated enum for its path: a categorical measure takes COUNT or
 * DISTINCT_COUNT, a numerical one any SimpleNumericalAggregationFunction, and '' (a pre-aggregated field) is no aggregation on
 * either path, so a hand-built `{ categorical: true, agg: '' }` renders no `aggregationFunction` instead of an empty string.
 */
export function measureField(datasetId: string, agg: FieldAgg, fieldId: string): MeasureField {
  if (agg.categorical) {
    return {
      categoricalMeasureField: {
        fieldId,
        column: columnId(datasetId, agg.column),
        aggregationFunction: agg.agg
          ? enumValue(
              'categorical aggregation',
              fieldId,
              agg.agg,
              Object.values(CategoricalAggregationFunction),
            )
          : undefined,
        formatConfiguration: stringFormat(agg.fmt),
      },
    };
  }
  return {
    numericalMeasureField: {
      fieldId,
      column: columnId(datasetId, agg.column),
      aggregationFunction: agg.agg
        ? {
            simpleNumericalAggregation: enumValue(
              'numerical aggregation',
              fieldId,
              agg.agg,
              Object.values(SimpleNumericalAggregationFunction),
            ),
          }
        : undefined,
      formatConfiguration: numericFormat(agg.fmt),
    },
  };
}

/** The granularity of a date dimension is checked against the generated TimeGranularity values; the other column types do not read it. */
export function dimensionField(
  datasetId: string,
  column: string,
  colType: ColumnType,
  fieldId: string,
  granularity: string = 'DAY',
): DimensionField {
  if (colType === ColumnType.DATETIME) {
    return {
      dateDimensionField: {
        fieldId,
        column: columnId(datasetId, column),
        dateGranularity: enumValue(
          'date granularity',
          fieldId,
          granularity,
          Object.values(TimeGranularity),
        ),
        hierarchyId: column,
      },
    };
  }
  if (colType === ColumnType.INTEGER || colType === ColumnType.DECIMAL) {
    return { numericalDimensionField: { fieldId, column: columnId(datasetId, column) } };
  }
  return { categoricalDimensionField: { fieldId, column: columnId(datasetId, column) } };
}

/**
 * A tooltip field named by the column name of one of the visual's wells (the member keeps the name `fieldId`): the
 * visual's constructor passes it through requireWellColumn and resolves it to the well's field id when it renders.
 */
export interface TooltipFieldSpec {
  readonly fieldId: string;
  readonly label?: string;
  readonly tooltipTarget?: TooltipTarget;
  readonly visibility?: Visibility;
}

const TOOLTIP_KEYS = ['fieldId', 'label', 'tooltipTarget', 'visibility'];

/** A tooltip item with the field id resolved by the caller. Refuses any key it would not carry over, so a misspelling cannot be lost. */
export function tooltipItem(item: TooltipFieldSpec, fieldId: string): TooltipItem {
  const unknown = Object.keys(item)
    .filter((k) => !TOOLTIP_KEYS.includes(k))
    .sort();
  if (unknown.length) {
    throw new Error(
      `Tooltip item '${item.fieldId}' carries unsupported keys ${JSON.stringify(unknown)}; supported: ${JSON.stringify(TOOLTIP_KEYS.slice().sort())}`,
    );
  }
  return {
    fieldTooltipItem: {
      fieldId,
      label: item.label,
      tooltipTarget: item.tooltipTarget,
      visibility: item.visibility ?? Visibility.VISIBLE,
    },
  };
}

// The stable key's separators, named in words so the hash is reproducible from its text in every jsii language; never written
// as a backslash-u escape here or in a test. Both are ASCII, so a Python or Go reader joins the same single code points.
const UNIT_SEPARATOR = String.fromCharCode(31); // ASCII unit separator: between the key's parts (kind, dataset identifier, the field names)
const RECORD_SEPARATOR = String.fromCharCode(30); // ASCII record separator: between the field names

/** Base of every typed visual: dataset, an explicit or derived id, a layout size hint. */
export abstract class QsVisual implements IVisual {
  /** The stable key of a visual: the parts kind, dataset identifier and the field names, the field names joined by the record separator and the three parts by the unit separator; '' when it passes no field names (the empty key of QsSectionHeader, QsPageTitle and a bare QsCustomContent). */
  private static keyOf(kind: string, datasetId: string, fieldNames: string[]): string {
    return fieldNames.length
      ? [kind, datasetId, fieldNames.join(RECORD_SEPARATOR)].join(UNIT_SEPARATOR)
      : '';
  }

  /**
   * The primitive placeOn hashes with: the first 12 hex of sha256(sheetId + '/' + stableKey + '/' + ordinal) over the
   * UTF-8 bytes, where ordinal is the visual's 0-based index among the siblings with the same key on that sheet, in
   * placement order (counted per sheet, never process-wide). Taking the key as given is what lets a subclass that
   * overrides stableKey (QsFormulaTable) be hashed by the key it reports.
   */
  public static deriveIdForKey(sheetId: string, stableKey: string, ordinal: number): string {
    return createHash('sha256')
      .update(`${sheetId}/${stableKey}/${ordinal}`)
      .digest('hex')
      .slice(0, 12);
  }

  /** The id a visual with the default key gets: builds the key with the pinned separators and delegates to deriveIdForKey. */
  public static deriveId(
    sheetId: string,
    kind: string,
    datasetId: string,
    fieldNames: string[],
    ordinal: number,
  ): string {
    return QsVisual.deriveIdForKey(sheetId, QsVisual.keyOf(kind, datasetId, fieldNames), ordinal);
  }

  public readonly datasetId: string;
  private readonly explicitId?: string;
  private readonly kind: string;
  private readonly fieldNames: string[];
  private placed?: VisualPlacement;
  private derivedId?: string;

  /**
   * `visualId` is the explicit id when given; otherwise the id is derived from the sheet id, the visual's stable
   * key (its chart kind, its dataset identifier and `fieldNames`: the column names in its wells; the narrative or
   * the serialized body for QsInsight and QsRawVisual; nothing for the three content visuals) and its ordinal among
   * the same-key siblings when QsSheet places the visual. Nothing is counted or recorded process-wide (there is no
   * registry: the sheet counts, and only the sheet), so adding a visual renumbers only the later siblings that share
   * its key, and two apps built in one process get the same ids in any order; a renamed field or a changed dataset
   * identifier changes the id, which is a real change to the visual and shows in the update diff. An explicit
   * visualId pins an id across such a change. An explicit '' is refused: it would be kept as the id, and numericTail('')
   * would give every field id an empty suffix (`cost.val.`); omit visualId to get a derived id.
   */
  protected constructor(datasetId: string, kind: string, fieldNames: string[], visualId?: string) {
    if (visualId !== undefined && visualId.length === 0) {
      throw new Error(
        `${kind}: an explicit visualId may not be empty; omit it to derive the id at placement`,
      );
    }
    this.explicitId = visualId;
    this.datasetId = datasetId;
    this.kind = kind;
    this.fieldNames = [...fieldNames];
  }

  /** The key the hash reads and QsSheet and SheetBuilder count same-key siblings by; it never depends on placement, so it is readable at any time, unlike visualId. A subclass may override it (QsFormulaTable returns the name passed to FormulaFile.fileName). */
  public get stableKey(): string {
    return QsVisual.keyOf(this.kind, this.datasetId, this.fieldNames);
  }
  /** The column names in this visual's wells, as given to the constructor (a copy); a layout reads them to size a table's cell. */
  public get wellColumns(): string[] {
    return [...this.fieldNames];
  }

  /** The sheet id and ordinal placeOn recorded, or undefined before placement; a sheet reads it to accept or refuse a visual placed by hand. */
  public get placement(): VisualPlacement | undefined {
    return this.placed ? { ...this.placed } : undefined;
  }

  /** The explicit id, or the derived one once the visual is placed; a derived id read before placement throws UnplacedVisualError (TypeScript-only). */
  public get visualId(): string {
    if (this.explicitId !== undefined) {
      return this.explicitId;
    }
    if (this.derivedId === undefined) {
      throw new UnplacedVisualError(
        `${this.kind}: visualId is derived when the visual is placed on a sheet (QsSheet and SheetBuilder place it); pass visualId to read it before placement`,
      );
    }
    return this.derivedId;
  }

  /**
   * Records the sheet id and the ordinal and fixes the derived id. `ordinal` is this visual's 0-based index among
   * the same-key siblings the caller has placed on that sheet so far (QsSheet and SheetBuilder count them by
   * `stableKey`, per sheet, never process-wide); the one-argument call is ordinal 0, a lone visual placed by hand.
   * It throws nothing about duplicates: a string names the sheet, so the visual sees no sibling, and the sheet that
   * takes it (QsSheet's constructor, SheetBuilder) is where duplicates and misfits are refused. A second call with the
   * same sheet id and ordinal is a no-op; one naming another sheet id or another ordinal throws VisualPlacementError,
   * because a visual sits on one sheet at one ordinal, and a silent no-op on a different ordinal would let the sheet's
   * count and the real ordinals drift apart. An ordinal that is not a non-negative integer (NaN, -1, 1.5) is refused
   * before any of that, as a plain Error: no sheet assigns such an ordinal, and NaN would make every repeated call look
   * like a different placement (NaN equals nothing, itself included).
   */
  public placeOn(sheetId: string, ordinal: number = 0): void {
    if (!Number.isInteger(ordinal) || ordinal < 0) {
      throw new Error(
        `${this.kind}: placeOn ordinal must be a non-negative integer (the visual's index among its same-key siblings on the sheet), got ${ordinal}`,
      );
    }
    if (this.placed !== undefined) {
      if (this.placed.sheetId === sheetId && this.placed.ordinal === ordinal) {
        return;
      }
      throw new VisualPlacementError(
        sheetId,
        ordinal,
        `${this.kind} '${this.visualId}' is already placed on sheet '${this.placed.sheetId}' at ordinal ${this.placed.ordinal} and cannot be placed on '${sheetId}' at ordinal ${ordinal}`,
      );
    }
    this.placed = { sheetId, ordinal };
    if (this.explicitId === undefined) {
      // this.stableKey, so an overriding subclass hashes the key it reports
      this.derivedId = QsVisual.deriveIdForKey(sheetId, this.stableKey, ordinal);
    }
  }

  /**
   * The wells rule, one check for every subclass: a sort or tooltip fallback that names a column outside this
   * visual's field wells (`fieldNames`, the columns the constructor was given) is refused, because the field id it would
   * produce is in no well and the service rejects the definition at deploy, after a synth that succeeded. Subclasses call
   * it in their constructors for sortBy, for QsTable's sortColumn (a FieldSort by a well's field id) and for every tooltip
   * field; a chart's sortColumn (QsBarChart, QsWaterfall) is a ColumnSort over any dataset column, not a well lookup, and
   * is not checked. The chart helpers (buildSortItems, buildTooltip) resolve a checked name to its field id and refuse
   * nothing a second time, and no visual carries a message of its own. `title` is the visual's title, written after the
   * kind (`QsWaterfall 'Bridge': sortBy ...`) so a dashboard with several charts says which one failed, and `hint` an
   * optional remedy appended after a semicolon; both are optional, so a two-argument call, requireWellColumn(role, name),
   * still compiles and behaves as before.
   */
  protected requireWellColumn(role: string, name: string, title?: string, hint?: string): void {
    if (!this.fieldNames.includes(name)) {
      const titled = title === undefined ? '' : ` '${title}'`;
      const wells = JSON.stringify([...new Set(this.fieldNames)].sort());
      const remedy = hint === undefined ? '' : `; ${hint}`;
      throw new Error(
        `${this.kind}${titled}: ${role} '${name}' is not in the field wells ${wells}${remedy}`,
      );
    }
  }

  public abstract toVisual(ctx: SheetContext): Visual;

  /** A layout size hint; readable once the id is (explicit, or after placement). */
  public sized(width?: number, height?: number): SizedRef {
    return { elementId: this.visualId, isTextBox: false, width, height };
  }
}

/**
 * The id a visual will carry once placed at (sheetId, ordinal), read WITHOUT placing it: its explicit id when it has one,
 * else the derived id placeOn would fix. QsSheet and SheetBuilder check duplicates with it BEFORE they change any state,
 * so a refused visual leaves no ordinal and no placement behind. A file export, not a member: it reads the explicit id
 * through the one public path, the visualId getter, and takes the getter's UnplacedVisualError as "derived, not yet placed".
 */
export function idAfterPlacement(v: QsVisual, sheetId: string, ordinal: number): string {
  try {
    return v.visualId;
  } catch (e) {
    if (UnplacedVisualError.isUnplacedVisualError(e)) {
      return QsVisual.deriveIdForKey(sheetId, v.stableKey, ordinal);
    }
    throw e;
  }
}
