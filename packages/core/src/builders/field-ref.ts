// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { NumberFormatConfiguration, TimeGranularity } from '../generated';
import { Field } from '../expr';
// formats.ts imports FormatHint back; neither module reads the other while it loads, so the cycle is harmless.
import { Formats } from '../visuals/formats';

export enum ColumnType {
  STRING = 'STRING',
  INTEGER = 'INTEGER',
  DECIMAL = 'DECIMAL',
  DATETIME = 'DATETIME',
}
export enum DataRole {
  MEASURE = 'MEASURE',
  DIMENSION = 'DIMENSION',
}
export enum FormatHint {
  CURRENCY = 'currency',
  PERCENT = 'percent',
  NUMBER = 'number',
  INTEGER = 'integer',
}
/** Aggregation semantics of a column; decides which aggregations a FieldRef refuses. */
export enum Semantic {
  ADDITIVE = 'additive',
  RATE = 'rate',
  CUMULATIVE = 'cumulative',
  STOCK = 'stock',
  AVERAGE = 'average',
  ENTITY_ID = 'entity_id',
}

/** An aggregated or dimensional field reference: what every visual takes in its field wells. */
export interface FieldAgg {
  readonly column: string;
  /** SUM, AVERAGE, MIN, MAX, COUNT, DISTINCT_COUNT, or '' for a pre-aggregated field or a dimension. */
  readonly agg: string;
  readonly fmt?: NumberFormatConfiguration;
  readonly categorical?: boolean;
  readonly label?: string;
  readonly fieldId?: string;
  readonly colType: ColumnType;
  readonly dataRole: DataRole;
  readonly datasetSource: string;
  readonly formatHint?: FormatHint;
  readonly granularity?: string;
}

export interface FieldRefProps {
  /**
   * The column name the dashboard references in field wells, filters and expressions: the dataset's
   * output (raw) column name. A friendly name is a display label that the label injector applies,
   * never a reference.
   */
  readonly name: string;
  readonly colType: ColumnType;
  readonly dataRole: DataRole;
  readonly datasetSource: string;
  readonly formatHint?: FormatHint;
  /** The pre-rename column name; defaults to name. */
  readonly rawName?: string;
  readonly datasetName?: string;
  readonly isJoined?: boolean;
  readonly datasetAbbrev?: string;
  readonly semantic?: Semantic;
}

/** A column reference enriched with dataset metadata; its methods build FieldAgg values. */
export class FieldRef {
  /** An untyped reference for a dynamic column name: STRING, DIMENSION, no hint. */
  public static fromRaw(name: string, dataset: string = ''): FieldRef {
    return new FieldRef({
      name,
      colType: ColumnType.STRING,
      dataRole: DataRole.DIMENSION,
      datasetSource: dataset,
      datasetName: dataset,
    });
  }

  public readonly name: string;
  public readonly colType: ColumnType;
  public readonly dataRole: DataRole;
  public readonly datasetSource: string;
  public readonly formatHint?: FormatHint;
  public readonly rawName: string;
  public readonly datasetName: string;
  public readonly isJoined: boolean;
  public readonly datasetAbbrev: string;
  public readonly semantic: Semantic;

  constructor(props: FieldRefProps) {
    this.name = props.name;
    this.colType = props.colType;
    this.dataRole = props.dataRole;
    this.datasetSource = props.datasetSource;
    this.formatHint = props.formatHint;
    this.rawName = props.rawName ?? props.name;
    this.datasetName = props.datasetName ?? props.datasetSource;
    this.isJoined = props.isJoined ?? false;
    this.datasetAbbrev = props.datasetAbbrev ?? '';
    this.semantic = props.semantic ?? Semantic.ADDITIVE;
  }

  /** The expression reference `{name}` as a string: the Field node's rendering, so the one name check applies. */
  public reference(): string {
    return this.expr().render();
  }
  /** The same reference as an expression node; the name check (non-empty, no brace) runs here. */
  public expr(): Field {
    return new Field(this.name);
  }
  /**
   * The joined-column spelling `{name}_{dataset}` when joined, else the name. A name that already
   * ends in the suffix is returned as it is.
   *
   * @deprecated A joined column is registered under the name the join outputs it as, and `name` is
   * that name; use `name`.
   */
  public suffixed(): string {
    const suffix = `_${this.datasetName}`;
    return this.isJoined && !this.name.endsWith(suffix) ? `${this.name}${suffix}` : this.name;
  }
  public isMeasure(): boolean {
    return this.dataRole === DataRole.MEASURE;
  }
  public isDimension(): boolean {
    return this.dataRole === DataRole.DIMENSION;
  }
  public isDate(): boolean {
    return this.colType === ColumnType.DATETIME;
  }

  public sum(fmt?: NumberFormatConfiguration, label?: string): FieldAgg {
    if (this.semantic === Semantic.RATE) {
      throw new Error(
        `Cannot SUM rate field '${this.name}'. Rates are not additive. Use .avg() for unweighted average or create a weighted calculated field.`,
      );
    }
    if (this.semantic === Semantic.CUMULATIVE) {
      throw new Error(
        `Cannot SUM cumulative field '${this.name}'. SUM of running totals produces Nx inflation. Use .max().`,
      );
    }
    if (this.semantic === Semantic.AVERAGE) {
      throw new Error(
        `Cannot SUM average field '${this.name}'. SUM of per-row averages is meaningless. Use a weighted average: numerator.sum() divided by denominator.sum().`,
      );
    }
    if (this.semantic === Semantic.STOCK) {
      throw new Error(
        `SUM on stock field '${this.name}' sums point-in-time snapshots across periods and inflates the value. Use .max() or .avg().`,
      );
    }
    if (this.semantic === Semantic.ENTITY_ID) {
      throw new Error(
        `SUM on entity id '${this.name}' adds identifiers, which has no meaning. Use .distinctCount().`,
      );
    }
    return this.aggregate('SUM', fmt, label);
  }
  public avg(fmt?: NumberFormatConfiguration, label?: string): FieldAgg {
    if (this.semantic === Semantic.CUMULATIVE) {
      throw new Error(
        `Cannot AVG cumulative field '${this.name}'. Use .max() for the latest value.`,
      );
    }
    if (this.semantic === Semantic.ENTITY_ID) {
      throw new Error(
        `AVERAGE on entity id '${this.name}' averages identifiers, which has no meaning. Use .distinctCount().`,
      );
    }
    return this.aggregate('AVERAGE', fmt, label);
  }
  public min(fmt?: NumberFormatConfiguration, label?: string): FieldAgg {
    return this.aggregate('MIN', fmt, label);
  }
  public max(fmt?: NumberFormatConfiguration, label?: string): FieldAgg {
    return this.aggregate('MAX', fmt, label);
  }
  /** COUNT; categorical when the column is a STRING. Refused on a rate or entity-id column, where it counts rows, not values. */
  public count(fmt?: NumberFormatConfiguration, label?: string): FieldAgg {
    if (this.semantic === Semantic.RATE) {
      throw new Error(
        `COUNT on rate field '${this.name}' counts rows, not rate values. For a unique entity count use .distinctCount().`,
      );
    }
    if (this.semantic === Semantic.ENTITY_ID) {
      throw new Error(
        `COUNT on entity id '${this.name}' counts rows, not unique entities. Use .distinctCount().`,
      );
    }
    return this.aggregate('COUNT', fmt, label, this.colType === ColumnType.STRING);
  }
  public distinctCount(fmt?: NumberFormatConfiguration, label?: string): FieldAgg {
    return this.aggregate('DISTINCT_COUNT', fmt, label, this.colType === ColumnType.STRING);
  }
  /** A field that is already an aggregate: read raw, no aggregation function. */
  public raw(fmt?: NumberFormatConfiguration, label?: string): FieldAgg {
    return this.aggregate('', fmt, label);
  }

  /**
   * The column as a dimension. It keeps the column's own data role: a MEASURE listed as a dimension is
   * what a table reads to render a numeric column as a categorical dimension.
   */
  public dim(label?: string, fieldId?: string): FieldAgg {
    return {
      column: this.name,
      agg: '',
      label,
      fieldId,
      colType: this.colType,
      dataRole: this.dataRole,
      datasetSource: this.datasetSource,
      formatHint: this.formatHint,
      categorical: false,
    };
  }
  /**
   * The column as a date dimension at a granularity. A numeric column is refused (a number is not a
   * date); a STRING column is admitted, because a date held as text is cast by the service. The
   * granularity must be one of the generated TimeGranularity values.
   */
  public dateDim(granularity: string = 'WEEK', label?: string): FieldAgg {
    if (this.colType === ColumnType.INTEGER || this.colType === ColumnType.DECIMAL) {
      throw new Error(
        `dateDim() on '${this.name}': a ${this.colType} column is not a date; use dim() for a numeric dimension`,
      );
    }
    const granularities = Object.values(TimeGranularity) as string[];
    if (!granularities.includes(granularity)) {
      throw new Error(
        `dateDim() on '${this.name}': granularity '${granularity}' is not one of ${JSON.stringify(granularities)}`,
      );
    }
    return {
      column: this.name,
      agg: '',
      label,
      colType: ColumnType.DATETIME,
      dataRole: DataRole.DIMENSION,
      datasetSource: this.datasetSource,
      formatHint: this.formatHint,
      granularity,
      categorical: false,
    };
  }

  private aggregate(
    agg: string,
    fmt?: NumberFormatConfiguration,
    label?: string,
    categorical: boolean = false,
  ): FieldAgg {
    const resolved = fmt ?? (this.formatHint ? Formats.forHint(this.formatHint) : undefined);
    return {
      column: this.name,
      agg,
      fmt: resolved,
      categorical,
      label,
      colType: this.colType,
      dataRole: this.dataRole,
      datasetSource: this.datasetSource,
      formatHint: this.formatHint,
    };
  }
}
