// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CustomContentType, Visibility, Visual } from '../generated';
import { QsVisual, SheetContext } from './base';

export interface QsCustomContentProps {
  readonly url: string;
  readonly datasetId: string;
  readonly visualId?: string;
}

/**
 * CustomContentVisual for a logo or embedded HTML (iframe content). Its stable key is empty (the
 * rule for the content visuals), so two on one sheet differ by ordinal.
 */
export class QsCustomContent extends QsVisual {
  public readonly url: string;

  constructor(props: QsCustomContentProps) {
    super(props.datasetId, 'QsCustomContent', [], props.visualId);
    this.url = props.url;
  }

  public toVisual(_ctx: SheetContext): Visual {
    return {
      customContentVisual: {
        visualId: this.visualId,
        title: { visibility: Visibility.HIDDEN },
        subtitle: { visibility: Visibility.HIDDEN },
        chartConfiguration: {
          contentUrl: this.url,
          contentType: CustomContentType.OTHER_EMBEDDED_CONTENT,
        },
        actions: [],
        dataSetIdentifier: this.datasetId,
      },
    };
  }
}

export interface QsRawVisualProps {
  readonly visual: Visual;
}

/**
 * The dataset a wrapped body works on: its own `dataSetIdentifier` when it has one (the insight and
 * content kinds), else the first `dataSetIdentifier` found in document order among the column
 * identifiers of `chartConfiguration.fieldWells` (the chart kinds). Nothing outside the wells is
 * read, so an action's source column or a sort never decides the dataset.
 */
function wrappedDatasetId(body: unknown): string | undefined {
  const own = (body as { dataSetIdentifier?: unknown } | null)?.dataSetIdentifier;
  if (typeof own === 'string' && own.length > 0) {
    return own;
  }
  const wells = (body as { chartConfiguration?: { fieldWells?: unknown } } | null)
    ?.chartConfiguration?.fieldWells;
  return firstDatasetIdentifier(wells);
}

function firstDatasetIdentifier(body: unknown): string | undefined {
  if (Array.isArray(body)) {
    for (const item of body) {
      const found = firstDatasetIdentifier(item);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }
  const own = (body as { dataSetIdentifier?: unknown }).dataSetIdentifier;
  if (typeof own === 'string' && own.length > 0) {
    return own;
  }
  for (const value of Object.values(body)) {
    const found = firstDatasetIdentifier(value);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/**
 * Escape hatch: a generated Visual placed as is. The constructor takes one deep copy of the input
 * (a JSON round trip, which also drops members set to undefined) and reads the id, the dataset and
 * the stable key from that copy, so a caller that reuses or edits its template afterwards changes
 * nothing here; a body with no id gets the derived one at placement. Every `toVisual` returns a
 * fresh copy, so a caller that edits the result changes nothing here either. The dataset is the
 * body's `dataSetIdentifier`, else the first one named by a column in
 * `chartConfiguration.fieldWells`; a body that names none is refused. Its stable key is the
 * serialized body with the body's own `dataSetIdentifier` (empty for a chart kind) as the dataset
 * part, so the ids derived for an id-less wrapped chart are the ones they were before the dataset
 * was read from the wells.
 */
export class QsRawVisual extends QsVisual {
  private readonly raw: Visual;
  private readonly keyDataset: string;
  private readonly keyBody: string;

  constructor(props: QsRawVisualProps) {
    const copy = JSON.parse(JSON.stringify(props.visual)) as Visual;
    const members = Object.entries(copy).filter(([, v]) => v !== undefined);
    if (members.length !== 1) {
      throw new Error(
        `QsRawVisual needs a Visual with exactly one visual kind set, got ${members.length}: ${JSON.stringify(members.map(([k]) => k))}`,
      );
    }
    const body = members[0][1] as { visualId?: string };
    const datasetId = wrappedDatasetId(body);
    if (datasetId === undefined) {
      throw new Error(
        `QsRawVisual: the '${members[0][0]}' body names no dataset (no dataSetIdentifier on it or on a column in its wells); add one so the visual belongs to a dataset`,
      );
    }
    const keyBody = JSON.stringify(copy);
    super(datasetId, 'QsRawVisual', [keyBody], body.visualId || undefined);
    this.raw = copy;
    this.keyBody = keyBody;
    const own = (body as { dataSetIdentifier?: unknown }).dataSetIdentifier;
    this.keyDataset = typeof own === 'string' ? own : '';
  }

  /** The kind, the body's own dataset identifier (empty for a chart kind) and the serialized body, joined by the base key's unit separator. */
  public override get stableKey(): string {
    return ['QsRawVisual', this.keyDataset, this.keyBody].join(String.fromCharCode(31));
  }

  public toVisual(_ctx: SheetContext): Visual {
    const out = JSON.parse(JSON.stringify(this.raw)) as Record<string, { visualId?: string }>;
    const kind = Object.keys(out).find((k) => out[k] !== undefined) as string;
    if (!out[kind].visualId) {
      out[kind].visualId = this.visualId;
    }
    return out as unknown as Visual;
  }
}
