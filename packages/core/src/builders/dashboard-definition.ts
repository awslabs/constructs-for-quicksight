// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Expr } from '../expr';
import { QsSheet } from '../visuals/sheet';
import {
  CalculatedFieldDef,
  CalculatedFieldOptions,
  DatasetDefinition,
} from './dataset-definition';
import { ColumnType, DataRole, FieldRef } from './field-ref';
import { ParameterSpec, effectiveMulti, validateParameterSpec } from './param-builder';
import { ParameterRef, ParameterType } from './parameter-ref';

/** The datasets a sheet generator may reference, by name. */
export class DatasetMap {
  constructor(private readonly entries: Record<string, DatasetDefinition>) {}
  public get(name: string): DatasetDefinition {
    const d = this.entries[name];
    if (!d) {
      throw new Error(`No dataset named '${name}'. Available: ${JSON.stringify(this.names())}`);
    }
    return d;
  }
  public names(): string[] {
    return Object.keys(this.entries).sort();
  }
  public first(): DatasetDefinition {
    const n = this.names()[0];
    if (n === undefined) {
      throw new Error('DatasetMap is empty');
    }
    return this.entries[n];
  }
}
/** Builds one sheet from the dashboard's datasets. */
export interface ISheetGenerator {
  generate(datasets: DatasetMap, options: Record<string, string>): QsSheet;
}

export interface SheetSpec {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly keyQuestions?: string[];
  readonly options?: Record<string, string>;
}
export interface DashboardSpec {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly datasets: string[];
  readonly sheets: SheetSpec[];
  readonly parameters: ParameterSpec[];
  readonly calculatedFields: CalculatedFieldDef[];
}

/** Fluent definition of a dashboard: datasets, sheets with their generators, parameters, calculated fields. */
export class DashboardDefinitionBuilder {
  public readonly name: string;
  private ttl?: string;
  private desc = '';
  private ds: string[] = [];
  private readonly sheetSpecs: SheetSpec[] = [];
  private readonly generators: Record<string, ISheetGenerator> = {};
  private readonly prm: ParameterSpec[] = [];
  private readonly calc: CalculatedFieldDef[] = [];
  constructor(name: string) {
    this.name = name;
  }

  public title(t: string): DashboardDefinitionBuilder {
    this.ttl = t;
    return this;
  }
  public description(text: string): DashboardDefinitionBuilder {
    this.desc = text;
    return this;
  }
  /**
   * The datasets this dashboard uses, each once. A dashboard that never calls this uses every registered dataset when the
   * family holds exactly one, and is refused when it holds more than one: declare which.
   */
  public datasets(defs: DatasetDefinition[]): DashboardDefinitionBuilder {
    const names = defs.map((d) => d.name);
    const repeated = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))].sort();
    if (repeated.length) {
      throw new Error(
        `Dashboard '${this.name}': datasets() lists ${repeated.map((n) => `'${n}'`).join(', ')} more than once; list each dataset once`,
      );
    }
    this.ds = names;
    return this;
  }
  public get datasetNames(): string[] {
    return [...this.ds];
  }
  /**
   * @internal The keys of the sheets declared so far, read with no validation: a reader that only needs to know which sheets a
   * dashboard has (the family builder, naming the dashboards that read a declaration) must not be stopped by a dashboard that is
   * still a draft, as `toDefinition()` stops at a missing title, description or sheet. Not a public member: `_`-prefixed and
   * stripped from the jsii assembly.
   */
  public get _sheetKeys(): string[] {
    return this.sheetSpecs.map((s) => s.name);
  }
  public sheet(spec: SheetSpec, generator: ISheetGenerator): DashboardDefinitionBuilder {
    if (this.generators[spec.name]) {
      throw new Error(`Dashboard '${this.name}': sheet '${spec.name}' is declared twice`);
    }
    this.sheetSpecs.push({ ...spec, keyQuestions: spec.keyQuestions ?? [] });
    this.generators[spec.name] = generator;
    return this;
  }
  public parameter(p: ParameterSpec): DashboardDefinitionBuilder {
    const full = { paramType: ParameterType.STRING, ...p };
    validateParameterSpec(full);
    this.prm.push(full);
    return this;
  }
  /** A dashboard-level calculated field. Its dataset is `opts.datasetSource` or, when the dashboard has one dataset, that one (resolved by the family builder). */
  public calculatedField(
    name: string,
    expression: Expr,
    opts: CalculatedFieldOptions,
  ): DashboardDefinitionBuilder {
    const explain = expression.explain();
    const latex = expression.latex();
    this.calc.push({
      name,
      expression: expression.render(),
      friendlyName: opts.friendlyName,
      format: opts.format,
      columnType: opts.columnType,
      dataRole: opts.dataRole,
      description: opts.description,
      datasetSource: opts.datasetSource,
      explain: explain ?? undefined,
      latex: latex ?? undefined,
    });
    return this;
  }
  /** A dashboard calculated field as a typed reference; the reference is the field's name (the friendly name is a display label). */
  public field(name: string): FieldRef {
    const cf = this.calc.find((c) => c.name === name);
    if (!cf) {
      throw new Error(
        `Dashboard '${this.name}' has no calculated field '${name}'. Available: ${JSON.stringify(this.calc.map((c) => c.name).sort())}`,
      );
    }
    return new FieldRef({
      name: cf.name,
      colType: cf.columnType ?? ColumnType.DECIMAL,
      dataRole: cf.dataRole ?? DataRole.MEASURE,
      datasetSource: cf.datasetSource ?? '',
      formatHint: cf.format,
      rawName: cf.name,
    });
  }
  public param(name: string): ParameterRef {
    const p = this.prm.find((x) => x.name === name);
    if (!p) {
      throw new Error(
        `Dashboard '${this.name}' has no parameter '${name}'. Available: ${JSON.stringify(this.prm.map((x) => x.name).sort())}`,
      );
    }
    return new ParameterRef({
      name: p.name,
      paramType: p.paramType,
      defaultValue: p.defaultValue,
      valuesFrom: p.valuesFrom,
      control: p.control,
      multiSelect: effectiveMulti(p),
    });
  }
  public generatorFor(sheetName: string): ISheetGenerator {
    const g = this.generators[sheetName];
    if (!g) {
      throw new Error(
        `Sheet '${sheetName}' not found in dashboard '${this.name}'. Available: ${JSON.stringify(Object.keys(this.generators).sort())}`,
      );
    }
    return g;
  }
  public optionsFor(sheetName: string): Record<string, string> {
    return { ...(this.sheetSpecs.find((s) => s.name === sheetName)?.options ?? {}) };
  }

  /** The dashboard spec the family builder consumes (toDefinition, not build: jsii refuses a member named build). */
  public toDefinition(): DashboardSpec {
    if (!this.ttl) {
      throw new Error(`Dashboard '${this.name}' requires a title`);
    }
    if (!this.desc) {
      throw new Error(
        `Dashboard '${this.name}' requires a description. Call .description('...') to set it. It appears on the generated overview sheet.`,
      );
    }
    for (const s of this.sheetSpecs) {
      if (!s.description) {
        throw new Error(
          `Sheet '${s.title}' in dashboard '${this.name}' requires a description. Pass it in the SheetSpec.`,
        );
      }
    }
    if (!this.sheetSpecs.length) {
      throw new Error(
        `Dashboard '${this.name}' requires at least one sheet (pass a SheetSpec and an ISheetGenerator to .sheet())`,
      );
    }
    const seen = new Set<string>();
    const dupes = new Set<string>();
    for (const p of this.prm) {
      if (seen.has(p.name)) {
        dupes.add(p.name);
      }
      seen.add(p.name);
    }
    if (dupes.size) {
      throw new Error(
        `Dashboard '${this.name}': Duplicate parameter names: ${JSON.stringify([...dupes].sort())}`,
      );
    }
    return {
      name: this.name,
      title: this.ttl,
      description: this.desc,
      datasets: [...this.ds],
      sheets: this.sheetSpecs.map((s) => ({ ...s })),
      parameters: [...this.prm],
      calculatedFields: [...this.calc],
    };
  }
}
