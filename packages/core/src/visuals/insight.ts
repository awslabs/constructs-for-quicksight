// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  Computation,
  DateAggregationFunction,
  MaximumMinimumComputationType,
  Visibility,
  Visual,
} from '../generated';
import {
  QsVisual,
  SheetContext,
  TextBoxRef,
  columnId,
  escAttr,
  escTitle,
  requirePixelLength,
} from './base';

/** The title and subtitle slots of an insight carry no text of their own (the narrative is the content), so every insight hides them unless asked. */
const DEFAULT_LABEL_VISIBILITY: Visibility = Visibility.HIDDEN;

export interface QsInsightProps {
  /** The whole `<narrative>...</narrative>` XML. Computations are referenced inside it with `<expression>`. */
  readonly narrative: string;
  readonly datasetId: string;
  readonly computations?: Computation[];
  readonly titleVisibility?: Visibility;
  readonly subtitleVisibility?: Visibility;
  readonly visualId?: string;
}

/** A custom-narrative InsightVisual for anything QsPageTitle and QsSectionHeader cannot style. */
export class QsInsight extends QsVisual {
  private readonly props: QsInsightProps;

  constructor(props: QsInsightProps) {
    super(props.datasetId, 'QsInsight', [props.narrative], props.visualId);
    if (!/^\s*<narrative>[\s\S]*<\/narrative>\s*$/.test(props.narrative)) {
      throw new Error('QsInsight: narrative must be the full <narrative>...</narrative> XML');
    }
    this.props = props;
  }

  public toVisual(_ctx: SheetContext): Visual {
    return {
      insightVisual: {
        visualId: this.visualId,
        title: { visibility: this.props.titleVisibility ?? DEFAULT_LABEL_VISIBILITY },
        subtitle: { visibility: this.props.subtitleVisibility ?? DEFAULT_LABEL_VISIBILITY },
        insightConfiguration: {
          computations: this.props.computations ?? [],
          customNarrative: { narrative: this.props.narrative },
        },
        actions: [],
        dataSetIdentifier: this.datasetId,
      },
    };
  }
}

export interface QsPageTitleProps {
  readonly text: string;
  readonly datasetId: string;
  readonly fontSize?: string;
  readonly visualId?: string;
}

/** Large centered page title (an InsightVisual with a custom narrative). */
export class QsPageTitle extends QsVisual {
  private readonly text: string;
  private readonly fontSize: string;

  constructor(props: QsPageTitleProps) {
    super(props.datasetId, 'QsPageTitle', [], props.visualId); // an empty key: two on one sheet differ by ordinal
    this.text = props.text;
    this.fontSize = props.fontSize ?? '54.88px';
    requirePixelLength('QsPageTitle', 'fontSize', this.fontSize);
  }

  public toVisual(_ctx: SheetContext): Visual {
    const narrative = `<narrative>\n  <block align="center">\n    <inline font-size="${escAttr(this.fontSize)}">\n      <b>\n        <u>${escTitle(this.text)}</u>\n      </b>\n    </inline>\n  </block>\n</narrative>`;
    return insight(this.visualId, this.datasetId, narrative);
  }
}

export interface QsSectionHeaderProps {
  readonly text: string;
  readonly datasetId: string;
  readonly fontSize?: string;
  readonly visualId?: string;
}

/** Section divider heading. */
export class QsSectionHeader extends QsVisual {
  private readonly text: string;
  private readonly fontSize: string;

  constructor(props: QsSectionHeaderProps) {
    super(props.datasetId, 'QsSectionHeader', [], props.visualId); // an empty key: two on one sheet differ by ordinal
    this.text = props.text;
    this.fontSize = props.fontSize ?? '22.4px';
    requirePixelLength('QsSectionHeader', 'fontSize', this.fontSize);
  }

  public toVisual(_ctx: SheetContext): Visual {
    return insight(
      this.visualId,
      this.datasetId,
      `<narrative>\n  <block align="center">\n    <inline font-size="${escAttr(this.fontSize)}">\n      <b>${escTitle(this.text)}</b>\n    </inline>\n  </block>\n</narrative>`,
    );
  }
}

function insight(visualId: string, datasetId: string, narrative: string): Visual {
  return {
    insightVisual: {
      visualId,
      title: { visibility: DEFAULT_LABEL_VISIBILITY },
      subtitle: { visibility: DEFAULT_LABEL_VISIBILITY },
      insightConfiguration: { computations: [], customNarrative: { narrative } },
      actions: [],
      dataSetIdentifier: datasetId,
    },
  };
}

/** Which date a QsSourceDataDate strip shows. */
export enum SourceDataDateMode {
  /** The latest date in the column. The computation hands a date-valued measure to a maximum/minimum insight, a shape the repository has no service check for, so it is opt-in. */
  LATEST = 'latest',
  /** The day with the most rows (the earliest on a tie), for a column that holds one data-through value on every row. The default. */
  MODAL = 'modal',
}

export interface QsSourceDataDateProps {
  readonly datasetId: string;
  readonly dateColumn: string;
  readonly label?: string;
  readonly fontSize?: string;
  /**
   * Which date to show; the default is MODAL. Any other value from an untyped caller is refused.
   */
  readonly mode?: SourceDataDateMode;
  readonly visualId?: string;
}

/**
 * One date from a dataset column as a compact "<label>: <date>" insight.
 * By default (MODAL) the computation is MAXIMUM over a COUNT of the column by day, which shows the day with the most rows (the
 * earliest on a tie). With LATEST it is MAXIMUM over the maximum of the date by day, which shows the latest date in the column;
 * that shape is not checked against the service, so a deploy can refuse it after a synth that succeeded.
 */
export class QsSourceDataDate extends QsVisual {
  /** The explanatory strip placed beside QsSourceDataDate visuals. */
  public static descriptionTextBox(sheetIdHint: string = 'sdd'): TextBoxRef {
    return {
      sheetTextBoxId: `sdd-desc-${sheetIdHint}`,
      content:
        '<text-box><block><inline font-size="10px"><b>Source Data Dates</b></inline></block><block><inline font-size="8px" color="#AAAAAA">Dates are automatically aligned to the nearest available reporting period.</inline></block></text-box>',
    };
  }

  private readonly dateColumn: string;
  private readonly label: string;
  private readonly fontSize: string;
  private readonly aggregation: DateAggregationFunction;

  constructor(props: QsSourceDataDateProps) {
    super(props.datasetId, 'QsSourceDataDate', [props.dateColumn], props.visualId);
    this.dateColumn = props.dateColumn;
    this.label = props.label ?? 'Source Data Date';
    this.fontSize = props.fontSize ?? '12px';
    requirePixelLength('QsSourceDataDate', 'fontSize', this.fontSize);
    const mode: string = props.mode ?? SourceDataDateMode.MODAL;
    if (mode !== SourceDataDateMode.LATEST && mode !== SourceDataDateMode.MODAL) {
      throw new Error(`QsSourceDataDate: mode '${mode}' must be 'latest' or 'modal'`);
    }
    this.aggregation =
      mode === SourceDataDateMode.LATEST
        ? DateAggregationFunction.MAX
        : DateAggregationFunction.COUNT;
  }

  public toVisual(_ctx: SheetContext): Visual {
    const col = columnId(this.datasetId, this.dateColumn);
    return {
      insightVisual: {
        visualId: this.visualId,
        title: { visibility: Visibility.HIDDEN },
        subtitle: { visibility: Visibility.HIDDEN },
        insightConfiguration: {
          computations: [
            {
              maximumMinimum: {
                computationId: `sdd-${this.visualId}`,
                name: 'SourceDataDate',
                typeProp: MaximumMinimumComputationType.MAXIMUM,
                time: {
                  dateDimensionField: {
                    fieldId: `${this.dateColumn}.sdd.${this.visualId}`,
                    column: col,
                  },
                },
                value: {
                  dateMeasureField: {
                    fieldId: `${this.dateColumn}.sdd-val.${this.visualId}`,
                    column: col,
                    aggregationFunction: this.aggregation,
                  },
                },
              },
            },
          ],
          customNarrative: {
            narrative: `<narrative>\n  <block align="left">\n    <inline font-size="${escAttr(this.fontSize)}" color="#888888">\n      <b>${escTitle(this.label)}:</b> <expression>SourceDataDate.timeValue.formattedValue</expression>\n    </inline>\n  </block>\n</narrative>`,
          },
        },
        actions: [],
        dataSetIdentifier: this.datasetId,
      },
    };
  }
}
