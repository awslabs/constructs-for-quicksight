// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  ColumnIdentifier,
  ParameterControl as ParameterControlStruct,
  ParameterDeclaration,
  ParameterValueType,
  SheetControlListType,
  TimeGranularity,
  ValueWhenUnsetOption,
  Visibility,
} from '../generated';
import { Expressions } from '../expr/parser';
import {
  blankComments,
  rollingDateColumn,
  unterminatedComment,
  withoutWhiteSpaceBetweenTokens,
} from '../expr/tokens';
import { ParameterControlType, ParameterType, ValuesFrom } from './parameter-ref';

export interface DefaultFromColumn {
  readonly dataset: string;
  readonly column: string;
  readonly stringColumn?: string;
}
/** A dashboard or dataset parameter as declared by a builder. */
export interface ParameterSpec {
  readonly name: string;
  /** Default STRING. Named paramType, not type, because type is a reserved word in Go. */
  readonly paramType?: ParameterType;
  readonly defaultValue?: string;
  /** Several static defaults; read by String parameters only, and refused on every other type (use defaultValue there). */
  readonly defaultValues?: string[];
  /** A rolling date; see RollingDate.check for the accepted family. */
  readonly defaultExpression?: string;
  /** The dataset a MIN({column}) or MAX({column}) default reads. */
  readonly defaultDataset?: string;
  readonly defaultFromColumn?: DefaultFromColumn;
  /**
   * @deprecated The same setting as multiSelect, kept as an alias: give one of the two. When both are given they must agree.
   */
  readonly multi?: boolean;
  readonly granularity?: TimeGranularity;
  readonly dynamic?: ValuesFrom;
  /** With `dynamic`: the column of the dynamic default's dataset that is matched against the signed-in user name. Absent, none is written. */
  readonly dynamicUserNameColumn?: string;
  /** With `dynamic`: the column of the dynamic default's dataset that is matched against the signed-in user's groups. Absent, none is written. */
  readonly dynamicGroupNameColumn?: string;
  readonly valuesFrom?: ValuesFrom;
  readonly values?: string[];
  readonly control?: ParameterControlType;
  readonly controlTitle?: string;
  /**
   * A Slider control's lowest value. A Slider control needs minimumValue, maximumValue, and stepSize, and any other control
   * refuses them. A Slider control's defaultValue lies between minimumValue and maximumValue, both included.
   */
  readonly minimumValue?: number;
  /** A Slider control's highest value, above minimumValue. */
  readonly maximumValue?: number;
  /**
   * The distance between two values a Slider control stops at, above zero. For an Integer parameter all three are integers a
   * number holds exactly.
   */
  readonly stepSize?: number;
  /**
   * One setting for both the declaration (multi-valued or single-valued) and the control (multi-select or single-select).
   * Absent, the parameter is single-valued and its control is single-select, also through ParameterRef. Only an explicit true makes both multi.
   */
  readonly multiSelect?: boolean;
  /** Sheet keys that show the control; undefined means all. */
  readonly sheets?: string[];
}

/**
 * Rolling dates. The service accepts only the closed family its console presets produce and refuses
 * anything else at dashboard creation with INVALID_ROLLING_DATE_EXPRESSION, which synth does not see.
 * The period must be the same on both sides, truncDate's argument must be now() itself, and the count
 * must be 1 or -1. White space is the expression parser's: a space, tab, carriage return and line feed are white space, and any
 * other character (a no-break space included) is not. It is ignored between the parts of the text and counts inside a quoted
 * period, so `truncDate(' MM', now())` is refused. A comment, closed or not, refuses the text: the preset shapes hold none and
 * the service is not confirmed to read one. A block comment that is never closed is reported with the parser's own message.
 */
export class RollingDate {
  private static readonly PERIOD = '(YYYY|Q|MM|WK|DD|HH|MI)';
  private static readonly NOW = '(?:now)\\(\\)';
  private static readonly SHAPES: RegExp[] = [
    new RegExp(`^${RollingDate.NOW}$`, 'i'),
    new RegExp(`^addDateTime\\(-1,'DD',${RollingDate.NOW}\\)$`, 'i'),
    new RegExp(`^truncDate\\('${RollingDate.PERIOD}',${RollingDate.NOW}\\)$`, 'i'),
    new RegExp(
      `^addDateTime\\((?:-1|1),'${RollingDate.PERIOD}',truncDate\\('\\1',${RollingDate.NOW}\\)\\)$`,
      'i',
    ),
    new RegExp(
      `^addDateTime\\(-1,'SS',truncDate\\('${RollingDate.PERIOD}',${RollingDate.NOW}\\)\\)$`,
      'i',
    ),
    new RegExp(
      `^addDateTime\\(-1,'SS',addDateTime\\((?:1|2),'${RollingDate.PERIOD}',truncDate\\('\\1',${RollingDate.NOW}\\)\\)\\)$`,
      'i',
    ),
  ];

  /** Returns the expression when it is one the service accepts; throws naming the family otherwise. */
  public static check(expression: string): string {
    if (unterminatedComment(expression) >= 0) {
      // The parser refuses the text with this one diagnostic, and it is the reason; the list of accepted shapes would hide it.
      const first = Expressions.parseWithDiagnostics(expression).errors[0];
      if (first !== undefined) {
        throw new Error(`${first.message} (at position ${first.position} of the expression text)`);
      }
    }
    // White space is the parser's (a no-break space is not), and it is dropped between tokens only: a quoted period keeps its white
    // space, so ' MM' is no preset. The preset shapes hold no comment and the service is not confirmed to read one, so a text that
    // holds one is refused: blanking changes a text exactly when it holds a comment.
    const blanked = blankComments(expression);
    const compact = withoutWhiteSpaceBetweenTokens(blanked);
    const accepted =
      blanked === expression &&
      (RollingDate.SHAPES.some((s) => s.test(compact)) || RollingDate.isColumn(expression));
    if (!accepted) {
      throw new Error(
        `'${expression}' is not a rolling date the service accepts. Accepted: now(); addDateTime(-1, 'DD', now()); truncDate('P', now()); addDateTime(-1|1, 'P', truncDate('P', now())); addDateTime(-1, 'SS', truncDate('P', now())); addDateTime(-1, 'SS', addDateTime(1|2, 'P', truncDate('P', now()))); MIN({column}); MAX({column}); with P one of YYYY, Q, MM, WK, DD, HH, MI and the same on both sides.`,
      );
    }
    return expression;
  }

  /**
   * The column of a MIN({column}) or MAX({column}) rolling date, else undefined. It is matched on the
   * original string, with whitespace allowed only outside the braces: a column name may hold spaces,
   * and stripping them would turn `MAX({Order Date})` into `OrderDate`. The name is read the way the
   * expression parser reads a reference, so `\}` is a closing brace and `\\` one backslash. A comment may stand around the call's
   * parts, as it may in an expression; `check` is stricter and refuses any comment.
   */
  public static column(expression: string): string | undefined {
    return rollingDateColumn(expression);
  }

  public static isColumn(expression: string): boolean {
    return RollingDate.column(expression) !== undefined;
  }

  private constructor() {}
}

/** The members that give a Slider control its range, in the order a message names them. */
const SLIDER_RANGE = ['minimumValue', 'maximumValue', 'stepSize'] as const;

/** Names for a message, listed the way the builders list them: "a", "a and b", "a, b, and c", with "or" for a choice. */
function listed(names: readonly string[], conjunction: 'and' | 'or'): string {
  return names.length < 3
    ? names.join(` ${conjunction} `)
    : `${names.slice(0, -1).join(', ')}, ${conjunction} ${names[names.length - 1]}`;
}

/** A range member as a message shows it: a number as JavaScript writes it, any other value as JSON. */
function shown(value: unknown): string {
  return typeof value === 'number' ? String(value) : JSON.stringify(value);
}

/**
 * Why a declaration's range members cannot be used, as a clause that follows the control's name ("a Slider control", "a
 * TextField control"), or undefined when they can be. A Slider control needs minimumValue, maximumValue, and stepSize, each a
 * finite number, with minimumValue below maximumValue, stepSize above zero, and, for an Integer parameter, all three integers a
 * number holds exactly. Any other control, and a parameter with no control, takes none of them, since it would drop them
 * without a word.
 */
function rangeProblem(
  range: Pick<ParameterSpec, 'minimumValue' | 'maximumValue' | 'stepSize'>,
  slider: boolean,
  paramType: ParameterType,
): string | undefined {
  if (!slider) {
    const given = SLIDER_RANGE.filter((k) => range[k] !== undefined);
    if (!given.length) {
      return undefined;
    }
    return `cannot use ${listed(given, 'or')}; only a slider has a range`;
  }
  const missing = SLIDER_RANGE.filter((k) => range[k] === undefined);
  if (missing.length) {
    const verb = missing.length > 1 ? 'are' : 'is';
    return `needs minimumValue, maximumValue, and stepSize, and ${listed(missing, 'and')} ${verb} not given`;
  }
  const notFinite = SLIDER_RANGE.filter((k) => !Number.isFinite(range[k]));
  if (notFinite.length) {
    const values = notFinite.map((k) => `${k} is ${shown(range[k])}`);
    return `needs finite numbers, and ${listed(values, 'and')}`;
  }
  const min = range.minimumValue!;
  const max = range.maximumValue!;
  const step = range.stepSize!;
  if (min >= max) {
    return `needs minimumValue below maximumValue, and minimumValue is ${min} with maximumValue ${max}`;
  }
  if (step <= 0) {
    return `needs a stepSize above zero, and stepSize is ${step}`;
  }
  if (paramType === ParameterType.INTEGER) {
    const notWhole = SLIDER_RANGE.filter((k) => !Number.isInteger(range[k]));
    if (notWhole.length) {
      const values = notWhole.map((k) => `${k} is ${range[k]}`);
      return `needs whole numbers for an Integer parameter, and ${listed(values, 'and')}`;
    }
    const notExact = SLIDER_RANGE.filter((k) => !Number.isSafeInteger(range[k]));
    if (notExact.length) {
      const values = notExact.map((k) => `${k} is ${range[k]}`);
      return `needs integers a number holds exactly (at most ${Number.MAX_SAFE_INTEGER} in size) for an Integer parameter, and ${listed(values, 'and')}`;
    }
  }
  return undefined;
}

/** The checks a ParameterSpec must pass before a declaration or control is built from it. */
export function validateParameterSpec(p: ParameterSpec): void {
  if (p.defaultExpression !== undefined) {
    RollingDate.check(p.defaultExpression);
  }
  const readsColumn = !!p.defaultExpression && RollingDate.isColumn(p.defaultExpression);
  if (readsColumn && !p.defaultDataset) {
    throw new Error(
      `Parameter '${p.name}': default '${p.defaultExpression}' reads a column, so defaultDataset must name the column's dataset.`,
    );
  }
  if (p.defaultDataset && !readsColumn) {
    throw new Error(
      `Parameter '${p.name}': defaultDataset '${p.defaultDataset}' is read only by a MIN({column}) or MAX({column}) default, and the default is ${JSON.stringify(p.defaultExpression)}.`,
    );
  }
  if (p.values !== undefined) {
    if (p.valuesFrom) {
      throw new Error(
        `Parameter '${p.name}': values and valuesFrom are exclusive; declare static values or link a dataset column, not both.`,
      );
    }
    if (!p.values.length) {
      throw new Error(
        `Parameter '${p.name}': values is empty; a control with no selectable values cannot be used. Omit values or list at least one.`,
      );
    }
    if (p.control !== ParameterControlType.DROPDOWN && p.control !== ParameterControlType.LIST) {
      throw new Error(
        `Parameter '${p.name}': values is only used by Dropdown and List controls, but control is ${JSON.stringify(p.control)}.`,
      );
    }
    const defaults = p.defaultValues ?? (p.defaultValue !== undefined ? [p.defaultValue] : []);
    const missing = defaults.filter((d) => !p.values!.includes(d));
    if (missing.length) {
      throw new Error(
        `Parameter '${p.name}': default ${JSON.stringify(missing)} is not among values ${JSON.stringify(p.values)}; the control could not offer it again once changed.`,
      );
    }
  }
  const paramType = p.paramType ?? ParameterType.STRING;
  if (p.control !== undefined && !ALLOWED_CONTROLS[paramType].includes(p.control)) {
    throw new Error(
      `Parameter '${p.name}': a ${paramType} parameter cannot have a ${p.control} control. Allowed for ${paramType}: ${JSON.stringify(ALLOWED_CONTROLS[paramType])}.`,
    );
  }
  if (
    (p.control === ParameterControlType.DROPDOWN || p.control === ParameterControlType.LIST) &&
    p.values === undefined &&
    !p.valuesFrom
  ) {
    throw new Error(
      `Parameter '${p.name}': a ${p.control} control needs values or valuesFrom; with neither it would offer nothing to pick.`,
    );
  }
  // a text field or a slider holds one value, and no member added to the declaration changes that, so a multi-select one is
  // refused before its range members are read: refused after them, a slider with no range would be sent to add one first
  if (
    (p.control === ParameterControlType.TEXT_FIELD || p.control === ParameterControlType.SLIDER) &&
    effectiveMulti(p)
  ) {
    throw new Error(
      `Parameter '${p.name}': a ${p.control} control holds a single value, so multiSelect cannot be true.`,
    );
  }
  // an Integer or Decimal default is read here as the declaration reads it, with the same words, so it is refused where the
  // parameter is declared, not only when its declaration is built; no added member makes it readable, so it is read before the
  // range members
  let defaultNumber: number | undefined;
  if (p.defaultValue !== undefined && paramType === ParameterType.INTEGER) {
    defaultNumber = int(p.defaultValue, p);
  } else if (p.defaultValue !== undefined && paramType === ParameterType.DECIMAL) {
    defaultNumber = num(p.defaultValue, p);
  }
  // a slider needs a whole range, and any other control would drop one, so the range members are checked for every control
  const rangeIssue = rangeProblem(p, p.control === ParameterControlType.SLIDER, paramType);
  if (rangeIssue !== undefined) {
    const subject = p.control ? `a ${p.control} control` : 'a parameter with no control';
    throw new Error(`Parameter '${p.name}': ${subject} ${rangeIssue}.`);
  }
  if (p.multi !== undefined && p.multiSelect !== undefined && p.multi !== p.multiSelect) {
    throw new Error(
      `Parameter '${p.name}': multi (${p.multi}) and multiSelect (${p.multiSelect}) are one setting and disagree; give multiSelect only.`,
    );
  }
  if (paramType === ParameterType.DATETIME && (p.multiSelect ?? p.multi) === true) {
    throw new Error(
      `Parameter '${p.name}': a DateTime parameter is single-valued, so multiSelect cannot be true.`,
    );
  }
  if (p.defaultValues !== undefined && paramType !== ParameterType.STRING) {
    throw new Error(
      `Parameter '${p.name}': defaultValues is read by String parameters only, and this one is ${paramType}; use defaultValue.`,
    );
  }
  // a slider runs from its minimum to its maximum, so a default outside the range could not be offered again once changed, as
  // a Dropdown or List default outside its values could not; the default was read and the range checked above
  if (
    p.control === ParameterControlType.SLIDER &&
    defaultNumber !== undefined &&
    (defaultNumber < p.minimumValue! || defaultNumber > p.maximumValue!)
  ) {
    throw new Error(
      `Parameter '${p.name}': default '${p.defaultValue}' is outside the Slider control's range, ${p.minimumValue} to ${p.maximumValue}; the control could not offer it again once changed.`,
    );
  }
  // the members below are read by one type each; on any other type they would be ignored whatever else is given, so the type
  // is refused first, ahead of the column requirements that would suggest adding a column fixes it
  if (paramType !== ParameterType.STRING) {
    const given = [
      p.dynamic ? 'dynamic' : undefined,
      p.dynamicUserNameColumn ? 'dynamicUserNameColumn' : undefined,
      p.dynamicGroupNameColumn ? 'dynamicGroupNameColumn' : undefined,
    ].filter((g) => g !== undefined);
    if (given.length) {
      throw new Error(
        `Parameter '${p.name}': ${given.join(', ')} ${given.length > 1 ? 'are' : 'is'} read by String parameters only, and this one is ${paramType}.`,
      );
    }
  }
  if (p.defaultFromColumn && paramType !== ParameterType.INTEGER) {
    throw new Error(
      `Parameter '${p.name}': defaultFromColumn (and its stringColumn) is read by Integer parameters only, and this one is ${paramType}.`,
    );
  }
  // a dynamic default is keyed to the signed-in user or group: with neither column it maps nobody to a value, and a column
  // without `dynamic` would be ignored, so both are refused
  if (p.dynamic && !p.dynamicUserNameColumn && !p.dynamicGroupNameColumn) {
    throw new Error(
      `Parameter '${p.name}': a dynamic default needs dynamicUserNameColumn or dynamicGroupNameColumn (or both); with neither, no signed-in user or group is mapped to a value.`,
    );
  }
  if (!p.dynamic && (p.dynamicUserNameColumn || p.dynamicGroupNameColumn)) {
    const given = [
      p.dynamicUserNameColumn ? 'dynamicUserNameColumn' : undefined,
      p.dynamicGroupNameColumn ? 'dynamicGroupNameColumn' : undefined,
    ].filter((g) => g !== undefined);
    throw new Error(
      `Parameter '${p.name}': ${given.join(' and ')} is read only with \`dynamic\`, which this parameter does not set.`,
    );
  }
  if (p.defaultFromColumn && !p.defaultFromColumn.stringColumn) {
    throw new Error(
      `Parameter '${p.name}': defaultFromColumn needs stringColumn, the column that is matched against the signed-in user and groups; without it no user or group is mapped to a value.`,
    );
  }
}

/**
 * The controls each parameter type can have; ParamBuilder.standaloneControl builds each of them. Slider and TextField are accepted
 * by the service for the numeric types and TextField for String. Both hold a single value, and a Slider control also needs
 * minimumValue, maximumValue, and stepSize; validateParameterSpec checks both. Exported for the family builder, which names the controls
 * that a type allows when it asks for a control of another type; whether a control is refused is decided by the declaration builder,
 * which the family builder asks. The builders index does not re-export it, so it is not part of the package's public surface.
 */
export const ALLOWED_CONTROLS: Record<ParameterType, ParameterControlType[]> = {
  [ParameterType.STRING]: [
    ParameterControlType.DROPDOWN,
    ParameterControlType.LIST,
    ParameterControlType.TEXT_FIELD,
  ],
  [ParameterType.INTEGER]: [
    ParameterControlType.SLIDER,
    ParameterControlType.TEXT_FIELD,
    ParameterControlType.DROPDOWN,
    ParameterControlType.LIST,
  ],
  [ParameterType.DECIMAL]: [
    ParameterControlType.SLIDER,
    ParameterControlType.TEXT_FIELD,
    ParameterControlType.DROPDOWN,
    ParameterControlType.LIST,
  ],
  [ParameterType.DATETIME]: [ParameterControlType.DATE_TIME_PICKER],
};

/**
 * Whether a parameter is multi-valued and its control multi-select: one answer for both. `multiSelect` wins, then the
 * deprecated `multi`; with neither, the parameter is single-valued and its control single-select, whatever its type and
 * control, so a parameter the service accepted as single-valued keeps that declaration.
 */
export function effectiveMulti(p: ParameterSpec): boolean {
  return p.multiSelect ?? p.multi ?? false;
}

/**
 * The names in `sources` (dataset name to identifier) that `reference` denotes: the dataset called that, and any dataset
 * whose identifier is that. One dataset appears once. A declaration, a rolling-date default and the dashboard's rolling-date
 * check all resolve a dataset through this, so a member never accepts by identifier what another refuses.
 */
export function datasetsNamed(sources: Record<string, string>, reference: string): string[] {
  return Object.keys(sources).filter((n) => n === reference || sources[n] === reference);
}

/**
 * The title a standalone control for a parameter shows: its `controlTitle`; with none, the friendly name of the dataset column a
 * `valuesFrom` links, else the name with each `_` turned into a space. `columnTitles` maps dataset name to column name to display
 * title, and `valuesFrom` may name its dataset by identifier. ParamBuilder.standaloneControl titles a control with this, and the
 * filter builder titles the picker a range end keeps with it, so one parameter shows under one title on every sheet.
 */
export function parameterControlTitle(
  p: ParameterSpec,
  datasetSources: Record<string, string>,
  columnTitles: Record<string, Record<string, string>> = {},
): string {
  let title = p.controlTitle ?? p.name.replace(/_/g, ' ');
  if (p.valuesFrom && !p.controlTitle) {
    // the titles are keyed by dataset name; valuesFrom may name the dataset by its identifier
    const named = datasetsNamed(datasetSources, p.valuesFrom.dataset);
    const titleKey = named.length === 1 ? named[0] : p.valuesFrom.dataset;
    const friendly = columnTitles[titleKey]?.[p.valuesFrom.column];
    if (friendly) {
      title = friendly;
    }
  }
  return title;
}

/**
 * The identifier a declaration names a dataset by, given the dataset's name or its identifier. A dashboard's map that does
 * not hold it is refused by name; an empty map (a call that was given no datasets) names the dataset as written.
 */
function datasetIdentifier(
  sources: Record<string, string>,
  dataset: string,
  p: ParameterSpec,
  what: string,
): string {
  if (!Object.keys(sources).length) {
    return dataset;
  }
  const matches = datasetsNamed(sources, dataset);
  if (matches.length === 1) {
    return sources[matches[0]];
  }
  const where = matches.length
    ? `matches ${matches.length} of the dashboard's datasets ${JSON.stringify(matches)} by name or identifier`
    : `is not one of the dashboard's datasets ${JSON.stringify(Object.keys(sources).sort())}`;
  throw new Error(`Parameter '${p.name}': ${what} names dataset '${dataset}', which ${where}.`);
}
function statics(p: ParameterSpec): string[] {
  return p.defaultValues ?? (p.defaultValue !== undefined ? [p.defaultValue] : []);
}
/** A plain decimal number: optional sign, digits with an optional fraction, optional exponent. Empty, blank, hex, binary, octal, Infinity and NaN are refused. */
const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function num(s: string, p: ParameterSpec): number {
  if (!DECIMAL_NUMBER.test(s)) {
    throw new Error(`Parameter '${p.name}': default '${s}' is not a decimal number`);
  }
  const n = Number(s);
  if (!Number.isFinite(n)) {
    throw new Error(`Parameter '${p.name}': default '${s}' is not a finite number`);
  }
  return n;
}
/** An Integer parameter's default: an optional sign and digits only, and a value a double holds exactly. A fraction, an exponent and anything past 2^53 - 1 are refused by name. */
const INTEGER_NUMBER = /^[+-]?\d+$/;
function int(s: string, p: ParameterSpec): number {
  if (!INTEGER_NUMBER.test(s)) {
    throw new Error(
      `Parameter '${p.name}': default '${s}' is not an integer; an Integer parameter takes digits with an optional sign, with no fraction or exponent`,
    );
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    throw new Error(
      `Parameter '${p.name}': default '${s}' is outside the integers a number holds exactly (at most ${Number.MAX_SAFE_INTEGER} in size)`,
    );
  }
  return n === 0 ? 0 : n; // a signed zero is written as 0
}

export class ParamBuilder {
  /** Deterministic control id: `<name lower, _ to ->-<sheet key without sheet_ and with _ to ->-param-control`. */
  public static controlId(name: string, sheetKey: string): string {
    return `${name.toLowerCase().replace(/_/g, '-')}-${sheetKey.replace(/^sheet_/, '').replace(/_/g, '-')}-param-control`;
  }

  public static declaration(
    p: ParameterSpec,
    datasetSources: Record<string, string> = {},
  ): ParameterDeclaration {
    validateParameterSpec(p);
    const paramType = p.paramType ?? ParameterType.STRING;
    const valueType = effectiveMulti(p)
      ? ParameterValueType.MULTI_VALUED
      : ParameterValueType.SINGLE_VALUED;
    const col = (ds: string, c: string, what: string): ColumnIdentifier => ({
      dataSetIdentifier: datasetIdentifier(datasetSources, ds, p, what),
      columnName: c,
    });
    // a typo in the dataset of a values link is refused here even when no control shows it
    if (p.valuesFrom) {
      datasetIdentifier(datasetSources, p.valuesFrom.dataset, p, 'valuesFrom');
    }
    switch (paramType) {
      case ParameterType.STRING: {
        const dynamic = p.dynamic;
        const defaultValues = dynamic
          ? {
              dynamicValue: {
                defaultValueColumn: col(dynamic.dataset, dynamic.column, 'dynamic'),
                userNameColumn: p.dynamicUserNameColumn
                  ? col(dynamic.dataset, p.dynamicUserNameColumn, 'dynamic')
                  : undefined,
                groupNameColumn: p.dynamicGroupNameColumn
                  ? col(dynamic.dataset, p.dynamicGroupNameColumn, 'dynamic')
                  : undefined,
              },
            }
          : { staticValues: statics(p) };
        return {
          stringParameterDeclaration: {
            name: p.name,
            parameterValueType: valueType,
            defaultValues,
            valueWhenUnset: { valueWhenUnsetOption: ValueWhenUnsetOption.RECOMMENDED_VALUE },
          },
        };
      }
      case ParameterType.DATETIME: {
        let defaultValues;
        if (p.defaultExpression) {
          defaultValues = {
            rollingDate: {
              expression: p.defaultExpression,
              dataSetIdentifier: p.defaultDataset
                ? datasetIdentifier(datasetSources, p.defaultDataset, p, 'defaultDataset')
                : undefined,
            },
          };
        } else if (
          p.defaultValue &&
          ['now()', 'now'].includes(p.defaultValue.trim().toLowerCase())
        ) {
          defaultValues = { rollingDate: { expression: 'NOW()' } };
        } else if (p.defaultValue) {
          defaultValues = { staticValues: [p.defaultValue] };
        } else {
          defaultValues = { rollingDate: { expression: 'NOW()' } };
        }
        return {
          dateTimeParameterDeclaration: {
            name: p.name,
            defaultValues,
            timeGranularity: p.granularity ?? TimeGranularity.DAY,
          },
        };
      }
      case ParameterType.INTEGER: {
        const def = p.defaultValue !== undefined ? int(p.defaultValue, p) : undefined;
        let defaultValues;
        if (p.defaultFromColumn) {
          const from = p.defaultFromColumn;
          // the user and group columns are written only when stringColumn names them
          const strCol = from.stringColumn
            ? col(from.dataset, from.stringColumn, 'defaultFromColumn')
            : undefined;
          defaultValues = {
            dynamicValue: {
              defaultValueColumn: col(from.dataset, from.column, 'defaultFromColumn'),
              userNameColumn: strCol,
              groupNameColumn: strCol,
            },
            staticValues: def !== undefined ? [def] : [],
          };
        } else {
          defaultValues = { staticValues: def !== undefined ? [def] : [] };
        }
        return {
          integerParameterDeclaration: {
            name: p.name,
            parameterValueType: valueType,
            defaultValues,
            valueWhenUnset:
              def !== undefined
                ? { customValue: def }
                : { valueWhenUnsetOption: ValueWhenUnsetOption.RECOMMENDED_VALUE },
          },
        };
      }
      case ParameterType.DECIMAL:
        return {
          decimalParameterDeclaration: {
            name: p.name,
            parameterValueType: valueType,
            defaultValues: {
              staticValues: p.defaultValue !== undefined ? [num(p.defaultValue, p)] : [],
            },
            valueWhenUnset: { valueWhenUnsetOption: ValueWhenUnsetOption.RECOMMENDED_VALUE },
          },
        };
      default:
        throw new Error(`Unknown parameter type: ${paramType}`);
    }
  }

  /**
   * A ParameterControl for a standalone parameter (one not bound to a filter) on one sheet, or undefined
   * when the parameter has no control or the sheet is out of its scope. `columnTitles` maps dataset name
   * to column name to display title; a linked column's title becomes the control title when no
   * controlTitle is given, and the linked column keeps the raw name, which is what the dataset outputs
   * (a friendly name is a display label only).
   */
  public static standaloneControl(
    p: ParameterSpec,
    sheetKey: string,
    datasetSources: Record<string, string>,
    columnTitles: Record<string, Record<string, string>> = {},
  ): ParameterControlStruct | undefined {
    validateParameterSpec(p);
    if (!p.control) {
      return undefined;
    }
    if (p.sheets && !p.sheets.includes(sheetKey)) {
      return undefined;
    }
    const controlId = ParamBuilder.controlId(p.name, sheetKey);
    const title = parameterControlTitle(p, datasetSources, columnTitles);
    const selectable = () => {
      if (p.values) {
        return { values: [...p.values] };
      }
      if (p.valuesFrom) {
        const source = datasetIdentifier(datasetSources, p.valuesFrom.dataset, p, 'valuesFrom');
        return {
          linkToDataSetColumn: { dataSetIdentifier: source, columnName: p.valuesFrom.column },
        };
      }
      return undefined;
    };
    const single = !effectiveMulti(p);
    switch (p.control) {
      case ParameterControlType.DROPDOWN:
        return {
          dropdown: {
            parameterControlId: controlId,
            sourceParameterName: p.name,
            title,
            typeProp: single
              ? SheetControlListType.SINGLE_SELECT
              : SheetControlListType.MULTI_SELECT,
            selectableValues: selectable(),
            displayOptions: {
              selectAllOptions: { visibility: single ? Visibility.HIDDEN : Visibility.VISIBLE },
              titleOptions: { visibility: Visibility.VISIBLE },
            },
          },
        };
      case ParameterControlType.LIST:
        return {
          list: {
            parameterControlId: controlId,
            sourceParameterName: p.name,
            title,
            typeProp: single
              ? SheetControlListType.SINGLE_SELECT
              : SheetControlListType.MULTI_SELECT,
            selectableValues: selectable(),
            displayOptions: {
              selectAllOptions: { visibility: Visibility.HIDDEN },
              titleOptions: { visibility: Visibility.VISIBLE },
              searchOptions: { visibility: Visibility.HIDDEN },
            },
          },
        };
      case ParameterControlType.DATE_TIME_PICKER:
        return {
          dateTimePicker: { parameterControlId: controlId, sourceParameterName: p.name, title },
        };
      case ParameterControlType.TEXT_FIELD:
        return {
          textField: { parameterControlId: controlId, sourceParameterName: p.name, title },
        };
      case ParameterControlType.SLIDER:
        // validateParameterSpec, above, refused a Slider control whose range is missing or cannot be built
        return {
          slider: {
            parameterControlId: controlId,
            sourceParameterName: p.name,
            title,
            minimumValue: p.minimumValue!,
            maximumValue: p.maximumValue!,
            stepSize: p.stepSize!,
          },
        };
      default: {
        // every ParameterControlType has a case above, so only a kind added without one reaches here
        const kind: never = p.control;
        throw new Error(
          `Parameter '${p.name}': ParamBuilder.standaloneControl does not build a ${JSON.stringify(kind)} control.`,
        );
      }
    }
  }

  private constructor() {}
}
