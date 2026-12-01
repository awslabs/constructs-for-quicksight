// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { TimeGranularity } from '../generated';
import type {
  CalculatedField,
  ColumnConfiguration,
  DashboardVersionDefinition,
  FilterControl,
  FilterGroup,
  ParameterControl as ParameterControlStruct,
  ParameterDeclaration,
  SheetDefinition,
} from '../generated';
import { DuplicateSheetError } from '../errors';
import { ExpressionTokens } from '../expr';
import { escapeName } from '../expr/tokens';
import { Formats } from '../visuals/formats';
import type { QsSheet } from '../visuals/sheet';
import { CalcFields, topologicalSort } from './calc-fields';
import { DatasetMap } from './dashboard-definition';
import type { DashboardDefinitionBuilder, DashboardSpec } from './dashboard-definition';
import { FilterControlType, FilterType } from './dataset-definition';
import type { CalculatedFieldDef, DatasetDefinition, DatasetSpec } from './dataset-definition';
import { FilterBuilder, OVERVIEW_SHEET_KEY } from './filter-builder';
import type { DatasetView, DatasetsView } from './filter-builder';
import { LabelInjector, buildColumnNameMap, buildOutputColumns } from './label-injector';
import { FormulaPayload, OverviewSheet } from './overview-sheet';
import type { Cadence, FormulaPayloadBody } from './overview-sheet';
import { ParamBuilder, RollingDate, datasetsNamed, effectiveMulti } from './param-builder';
import type { ParameterSpec } from './param-builder';
import { ParameterType } from './parameter-ref';

/** The service accepts at most this many sheets in one dashboard; the generated overview counts as one. */
const MAX_SHEETS = 20;

export interface FamilyDashboardOptions {
  readonly cadences?: Cadence[];
  /** Dataset name to the label shown under its source step in the formula payload; absent, the identifier. */
  readonly sourceLabels?: Record<string, string>;
  readonly brandTitle?: string;
  readonly logoUrl?: string;
  /** Dataset name to ARN for the identifier declarations; absent, the `${cfq:dataset:<identifier>}` placeholder is written (not ARN-shaped; the enclosing Dashboard's `dataSets` entry for that identifier, the CDK adapter and the CLI resolve it; one with no entry stays unbound and rule CFQ-DATASET-004 flags it). */
  readonly dataSetArns?: Record<string, string>;
}
/** One dashboard of the family: `name` says which, `definition` is what the `Dashboard` construct takes. */
export interface FamilyDashboardOutput {
  readonly name: string;
  readonly definition: DashboardVersionDefinition;
  readonly formulaPayload: FormulaPayloadBody;
  readonly formulaFileName: string;
  readonly sheets: QsSheet[];
}
/** What one build's generators produced: the per-build dataset copies (with the dashboard's fields injected) and the sheets by key. File-internal: an inline-shaped return would not be jsii-valid on a public member, and nothing outside reads it. */
interface SheetObjects {
  readonly datasets: DatasetMap;
  readonly copies: Record<string, DatasetDefinition>;
  readonly sheets: Record<string, QsSheet>;
}

/** Own-key test for the string-keyed maps below: a name such as `constructor` is not already present. */
function has(map: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(map, key);
}
/** A value's JSON text with the members of every nested object in key order, so the order a struct lists its members in (a struct rebuilt across jsii lists them in the assembly's order) never changes the text. */
function stableText(v: unknown): string | undefined {
  return JSON.stringify(v, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, (value as Record<string, unknown>)[k]]),
        )
      : value,
  );
}
/**
 * The members in which two specs of one parameter name differ, sorted; empty when they are the same parameter. The type
 * and the multi-select setting are compared as they resolve (the defaults applied, `multi` read as `multiSelect`), so a spec
 * that spells a default out equals one that leaves it out. Members are compared by their key-sorted text, so a nested
 * object spelled with its members in another order is the same value.
 */
function differingFields(
  a: ParameterSpec,
  b: ParameterSpec,
  sources: Record<string, string>,
): string[] {
  // a dataset named by its name and by its identifier is one dataset; one that resolves to none or to several stays as
  // written, and the declaration refuses it
  const ident = (dataset: string): string => {
    const m = datasetsNamed(sources, dataset);
    return m.length === 1 ? sources[m[0]] : dataset;
  };
  const link = <T extends { readonly dataset: string }>(l: T | undefined): T | undefined =>
    l ? { ...l, dataset: ident(l.dataset) } : l;
  const resolved = (p: ParameterSpec): Record<string, unknown> => {
    const out: Record<string, unknown> = {
      ...p,
      paramType: p.paramType ?? ParameterType.STRING,
      multiSelect: effectiveMulti(p),
    };
    delete out.multi;
    for (const k of ['valuesFrom', 'dynamic', 'defaultFromColumn'] as const) {
      if (p[k]) {
        out[k] = link(p[k]);
      }
    }
    if (p.defaultDataset) {
      out.defaultDataset = ident(p.defaultDataset);
    }
    return out;
  };
  const x = resolved(a);
  const y = resolved(b);
  return [...new Set([...Object.keys(x), ...Object.keys(y)])]
    .filter((k) => stableText(x[k]) !== stableText(y[k]))
    .sort();
}
function emittedParameterNames(params: ParameterDeclaration[]): Set<string> {
  const s = new Set<string>();
  for (const p of params) {
    for (const d of [
      p.stringParameterDeclaration,
      p.dateTimeParameterDeclaration,
      p.integerParameterDeclaration,
      p.decimalParameterDeclaration,
    ]) {
      if (d) {
        s.add(d.name);
      }
    }
  }
  return s;
}
function controlIdOf(c: ParameterControlStruct): { id?: string; param?: string } {
  const b = c.dateTimePicker ?? c.dropdown ?? c.list ?? c.slider ?? c.textArea ?? c.textField;
  return { id: b?.parameterControlId, param: b?.sourceParameterName };
}
function filterControlIdOf(c: FilterControl): string | undefined {
  return (
    c.dropdown ??
    c.list ??
    c.dateTimePicker ??
    c.textField ??
    c.slider ??
    c.textArea ??
    c.crossSheet ??
    c.relativeDateTime
  )?.filterControlId;
}

/** Registers datasets and dashboards and assembles one DashboardVersionDefinition per dashboard. */
export class DashboardFamilyBuilder {
  private readonly datasets: Record<string, DatasetDefinition> = {};
  private readonly dashboards: Record<string, DashboardDefinitionBuilder> = {};
  public dataset(definition: DatasetDefinition): DashboardFamilyBuilder {
    if (has(this.datasets, definition.name)) {
      throw new Error(`Dataset '${definition.name}' is registered twice`);
    }
    this.datasets[definition.name] = definition;
    return this;
  }
  public dashboard(definition: DashboardDefinitionBuilder): DashboardFamilyBuilder {
    if (has(this.dashboards, definition.name)) {
      throw new Error(`Dashboard '${definition.name}' is registered twice`);
    }
    this.dashboards[definition.name] = definition;
    return this;
  }
  public get datasetNames(): string[] {
    return Object.keys(this.datasets).sort();
  }
  public get dashboardNames(): string[] {
    return Object.keys(this.dashboards).sort();
  }

  private spec(name: string): DashboardSpec {
    const b = this.dashboards[name];
    if (!b) {
      throw new Error(
        `No dashboard named '${name}'. Available: ${JSON.stringify(this.dashboardNames)}`,
      );
    }
    return b.toDefinition();
  }
  /**
   * The datasets a dashboard uses: the ones it listed, else, when it listed none, the one registered dataset. A dashboard that
   * lists none while several are registered is refused, because registering one more dataset would silently change its
   * declarations, filters and parameters.
   */
  private dashboardDatasetNames(spec: DashboardSpec): string[] {
    if (!spec.datasets.length && this.datasetNames.length > 1) {
      throw new Error(
        `Dashboard '${spec.name}' never calls .datasets() and ${this.datasetNames.length} datasets are registered ${JSON.stringify(this.datasetNames)}; list the datasets it uses`,
      );
    }
    return (spec.datasets.length ? spec.datasets : this.datasetNames).slice().sort();
  }
  private datasetSpecs(dashboardName: string, names: string[]): Record<string, DatasetSpec> {
    const out: Record<string, DatasetSpec> = {};
    const ownerOf: Record<string, string> = {};
    for (const n of names) {
      const d = this.datasets[n];
      if (!d) {
        throw new Error(
          `Dashboard '${dashboardName}' names dataset '${n}', which is not registered`,
        );
      }
      out[n] = d.toSpec();
      const id = out[n].identifier;
      if (has(ownerOf, id)) {
        throw new Error(
          `Dashboard '${dashboardName}': datasets '${ownerOf[id]}' and '${n}' share the identifier '${id}'; the dashboard would declare it twice and every visual naming it would be ambiguous, so give one of them an identifier of its own`,
        );
      }
      ownerOf[id] = n;
    }
    return out;
  }
  /** The filter layer's view of the dashboard's datasets. */
  public datasetsView(dashboardName: string): Record<string, DatasetView> {
    return this.datasetSpecs(dashboardName, this.dashboardDatasetNames(this.spec(dashboardName)));
  }
  /** The matched datasets, each with its identifier and whether the value matched its name, its identifier or both. */
  private describeMatches(value: string, matches: string[]): string {
    return matches
      .map((n) => {
        const identifier = this.datasets[n]?.identifier;
        const how =
          value === n && value === identifier
            ? 'name and identifier'
            : value === n
              ? 'name'
              : 'identifier';
        return `'${n}' (identifier '${identifier}', matched by ${how})`;
      })
      .join('; ');
  }
  /** Each dashboard calculated field's dataset: its declared datasetSource (a name or identifier matching exactly one), else the sole dataset; anything else is refused. */
  private resolveCalcFieldDatasets(spec: DashboardSpec, names: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const cf of spec.calculatedFields) {
      out[cf.name] = this.calcFieldDataset(spec, cf, names);
    }
    return out;
  }
  /** One dashboard calculated field's dataset: see resolveCalcFieldDatasets. */
  private calcFieldDataset(spec: DashboardSpec, cf: CalculatedFieldDef, names: string[]): string {
    if (cf.datasetSource) {
      const matches = names.filter(
        (n) => cf.datasetSource === n || cf.datasetSource === this.datasets[n]?.identifier,
      );
      if (!matches.length) {
        throw new Error(
          `Dashboard '${spec.name}': calculated field '${cf.name}' declares datasetSource='${cf.datasetSource}', which matches none of the dashboard's datasets ${JSON.stringify(names)}.`,
        );
      }
      if (matches.length > 1) {
        throw new Error(
          `Dashboard '${spec.name}': calculated field '${cf.name}' declares datasetSource='${cf.datasetSource}', which matches ${matches.length} datasets: ${this.describeMatches(cf.datasetSource, matches)}. A datasetSource matches a dataset's name or its identifier, so no value of it picks one of these; give the datasets names and identifiers that do not overlap.`,
        );
      }
      return matches[0];
    }
    if (names.length === 1) {
      return names[0];
    }
    throw new Error(
      `Dashboard '${spec.name}': calculated field '${cf.name}' has no datasetSource and the dashboard has ${names.length} datasets ${JSON.stringify(names)}. Declare datasetSource on the field.`,
    );
  }
  /**
   * A dashboard field name that two fields put on different datasets is refused, naming both datasets. The map
   * resolveCalcFieldDatasets returns is keyed by field name, so it keeps one dataset per name and the other field would be
   * checked, injected and ordered against the wrong dataset. The same name twice on one dataset is refused later, by
   * checkDashboardFieldNames.
   */
  private checkRepeatedDashboardFields(spec: DashboardSpec, names: string[]): void {
    const datasetsOf: Record<string, string[]> = {};
    for (const cf of spec.calculatedFields) {
      const ds = this.calcFieldDataset(spec, cf, names);
      const seen = has(datasetsOf, cf.name) ? datasetsOf[cf.name] : (datasetsOf[cf.name] = []);
      if (!seen.includes(ds)) {
        seen.push(ds);
      }
    }
    const problems = Object.keys(datasetsOf)
      .filter((field) => datasetsOf[field].length > 1)
      .map(
        (field) =>
          `'${field}' is declared on datasets ${datasetsOf[field].map((d) => `'${d}'`).join(' and ')}`,
      );
    if (problems.length) {
      throw new Error(
        `Dashboard '${spec.name}': ${problems.length} calculated field name(s) are declared on more than one dataset: ${problems.join('; ')}. A dashboard field is emitted under its name, so give each field a name of its own.`,
      );
    }
  }
  /**
   * The dataset handles and the sheets each generator returns, before the overview and the controls. Each build works on
   * clone()s of the registered datasets (deep copies): the dashboard's calculated fields are injected into the copies, so a
   * field of dashboard A is never visible to dashboard B's generators and the registered dataset is never changed.
   * buildDashboard(name) runs this for every build, so both entry points clone: toDashboards() and a by-name
   * buildDashboard('a') then buildDashboard('b') leak nothing between dashboards. Private: its return type is file-internal
   * and nothing outside the class reads it.
   */
  private sheetObjects(dashboardName: string, spec: DashboardSpec, names: string[]): SheetObjects {
    const builder = this.dashboards[dashboardName];
    const calcDs = this.resolveCalcFieldDatasets(spec, names);
    const copies: Record<string, DatasetDefinition> = Object.fromEntries(
      names.map((n) => [n, this.datasets[n].clone()]),
    );
    for (const cf of spec.calculatedFields) {
      copies[calcDs[cf.name]].addExternalCalculatedField(cf);
    }
    const map = new DatasetMap(copies);
    const sheets: Record<string, QsSheet> = {};
    for (const s of spec.sheets) {
      sheets[s.name] = builder.generatorFor(s.name).generate(map, builder.optionsFor(s.name));
    }
    return { datasets: map, copies, sheets };
  }

  public buildDashboard(name: string, options: FamilyDashboardOptions = {}): FamilyDashboardOutput {
    const spec = this.spec(name);
    // the generated overview takes one of the service's sheet slots
    if (spec.sheets.length + 1 > MAX_SHEETS) {
      throw new Error(
        `Dashboard '${name}': ${spec.sheets.length} sheets plus the generated overview make ${spec.sheets.length + 1}, and the service accepts at most ${MAX_SHEETS}; drop ${spec.sheets.length + 1 - MAX_SHEETS} or split the dashboard`,
      );
    }
    const names = this.dashboardDatasetNames(spec);
    const specs = this.datasetSpecs(name, names);
    const view: DatasetsView = specs;
    for (const n of names) {
      this.datasets[n].checkCalculatedFieldReferences();
    }
    this.checkRepeatedDashboardFields(spec, names);
    const calcDs = this.resolveCalcFieldDatasets(spec, names);
    this.checkDashboardFieldNames(name, spec, view, calcDs);
    // the dashboard's own fields, against their datasets: the datasets' fields are checked above
    this.checkDashboardFieldReferences(name, spec, view, calcDs);
    const { datasets: map, sheets: generated } = this.sheetObjects(name, spec, names);
    const payload = FormulaPayload.toBody(
      names.map((n) => specs[n]),
      spec,
      options.cadences,
      options.sourceLabels,
    );
    const formulaFileName = FormulaPayload.fileName(name, payload);
    const naReasons = [...new Set(names.flatMap((n) => specs[n].naReasons))].sort();
    // The generated overview takes the one key the filter layer excludes by exact match and an explicit id; a user sheet may hold neither.
    if (OVERVIEW_SHEET_KEY in generated) {
      throw new DuplicateSheetError(
        { sheetKey: OVERVIEW_SHEET_KEY },
        `dashboard '${name}': sheet key '${OVERVIEW_SHEET_KEY}' is the generated overview's key; a user sheet cannot take it (it would have replaced the overview silently)`,
      );
    }
    const overview = new OverviewSheet({
      dashboard: spec,
      datasetId: map.first().identifier,
      brandTitle: options.brandTitle,
      logoUrl: options.logoUrl,
      naReasons: naReasons.length ? naReasons : undefined,
      formulaJsonFilename: formulaFileName,
    }).toSheet();
    const sheets: Record<string, QsSheet> = { [OVERVIEW_SHEET_KEY]: overview, ...generated };
    const idOwner: Record<string, string> = {};
    for (const [key, s] of Object.entries(sheets)) {
      if (s.sheetId in idOwner) {
        throw new DuplicateSheetError(
          { sheetId: s.sheetId },
          `dashboard '${name}': sheet id '${s.sheetId}' is used by sheets '${idOwner[s.sheetId]}' and '${key}'; the service refuses a repeated SheetId, so give one of them a sheetId of its own`,
        );
      }
      idOwner[s.sheetId] = key;
    }
    // Scope filter groups of every sheet; an id must be unique across the dashboard and a derived id carries only a prefix of the sheet id.
    const scopeGroups = Object.values(sheets).flatMap((s) => s.scopeFilterGroups());
    const ids = scopeGroups.map((g) => g.filterGroupId);
    const repeated = [
      ...new Set(ids.filter((id) => ids.indexOf(id) !== ids.lastIndexOf(id))),
    ].sort();
    if (repeated.length) {
      throw new Error(
        `dashboard '${name}': scope filter groups ${JSON.stringify(repeated)} appear more than once; the service needs a filter group id unique across the dashboard, so give each a filterId of its own`,
      );
    }
    const sheetIds = Object.fromEntries(Object.entries(sheets).map(([k, s]) => [k, s.sheetId]));
    // Every dashboard field reaches the filter layer with the dataset it resolved to, so the shared-filter reach check sees it.
    const dashboardFields = spec.calculatedFields.map((cf) => ({
      ...cf,
      datasetSource: calcDs[cf.name],
    }));
    // Parameters: the dashboard's, then each dataset's, then one DateTime parameter per Time filter bound to an undeclared
    // parameter. A name that two sources declare is one declaration when their specs are identical and is refused when they
    // differ, so a later source never replaces an earlier one unseen.
    const sources = Object.fromEntries(names.map((n) => [n, specs[n].identifier]));
    const paramSpecs: ParameterSpec[] = [];
    const declaredBy: Record<string, { spec: ParameterSpec; from: string; synthesized: boolean }> =
      {};
    const declare = (p: ParameterSpec, from: string, synthesized: boolean): void => {
      const prior = has(declaredBy, p.name) ? declaredBy[p.name] : undefined;
      if (prior) {
        const differing = differingFields(prior.spec, p, sources);
        if (differing.length) {
          throw new Error(
            `Dashboard '${name}': parameter '${p.name}' is declared by ${prior.from} and by ${from} with different specs (${differing.join(', ')}); declare it once, or make the two declarations identical`,
          );
        }
        return;
      }
      declaredBy[p.name] = { spec: p, from, synthesized };
      paramSpecs.push(p);
    };
    spec.parameters.forEach((p) => declare(p, 'the dashboard', false));
    for (const n of names) {
      specs[n].parameters.forEach((p) => declare(p, `dataset '${n}'`, false));
    }
    for (const n of names) {
      for (const f of specs[n].filters) {
        if (!f.parameter) {
          continue;
        }
        const prior = has(declaredBy, f.parameter) ? declaredBy[f.parameter] : undefined;
        if (prior && !prior.synthesized) {
          // A source declares it: the declaration is that source's, whatever type the filter wants. The control the filter layer
          // makes for a parameter-bound Dropdown or List filter is always single-select and ignores the filter's multiSelect, so
          // a multi-valued declaration disagrees with it whatever the filter says.
          if (
            (f.control === FilterControlType.DROPDOWN || f.control === FilterControlType.LIST) &&
            effectiveMulti(prior.spec)
          ) {
            throw new Error(
              `Dashboard '${name}': parameter '${f.parameter}' is declared multi-valued by ${prior.from}, and the filter on dataset '${n}' that binds it makes a single-select ${f.control} control, which cannot offer several values; declare the parameter single-valued (without multiSelect), or bind no multi-valued declaration to a filter control`,
            );
          }
          continue;
        }
        const t = f.filterType ?? FilterType.CATEGORY;
        const synthesized: ParameterSpec =
          t === FilterType.TIME || t === FilterType.TIME_RANGE || t === FilterType.RELATIVE_DATE
            ? {
                name: f.parameter,
                paramType: ParameterType.DATETIME,
                granularity: TimeGranularity.DAY,
                defaultExpression: f.defaultExpression,
                defaultDataset:
                  f.defaultExpression && RollingDate.isColumn(f.defaultExpression) ? n : undefined,
              }
            : {
                name: f.parameter,
                // single-valued: the control the filter layer makes for a parameter-bound filter is single-select, whatever the filter's multiSelect
                paramType: ParameterType.STRING,
              };
        declare(synthesized, `the filter on dataset '${n}'`, true);
      }
    }
    // The filter layer keeps one standalone control per parameter name and sheet, so two sources of one name make one control.
    const filters = FilterBuilder.filtersFromDatasets(
      view,
      sheetIds,
      spec.parameters,
      dashboardFields,
    );
    const filterGroups: FilterGroup[] = [...filters.filterGroups, ...scopeGroups];
    const parameters: ParameterDeclaration[] = paramSpecs.map((p) =>
      ParamBuilder.declaration(p, sources),
    );
    const parameterNames = emittedParameterNames(parameters);
    this.checkRollingDateDefaults(name, parameters, specs, paramSpecs);
    // Calculated fields: datasets' (with OR groups and unified filter columns), then KPI target aliases, then the dashboard's; each under its name, expressions as written (raw references).
    const calcFields: CalculatedField[] = CalcFields.fromDatasets(view);
    const seen = new Set(calcFields.map((c) => c.name));
    // The shadow set the KPI alias reads: every output name of each dataset (columns, joined columns, its fields) plus the
    // dashboard's own fields on that dataset. The name key and the identifier key share one array, so one push reaches both.
    const outputColumns = buildOutputColumns(view);
    for (const cf of spec.calculatedFields) {
      outputColumns[calcDs[cf.name]].push(cf.name);
    }
    const injector = new LabelInjector(buildColumnNameMap(view), outputColumns);
    const rendered: Record<string, SheetDefinition> = Object.fromEntries(
      Object.entries(sheets).map(([k, s]) => [k, s.toSheetDefinition()]),
    );
    const labeled: Record<string, SheetDefinition> = Object.fromEntries(
      Object.entries(rendered).map(([k, d]) => [k, injector.injectSheet(d)]),
    );
    // A repeated calculated-field name is refused, never dropped: the service refuses a repeated name, and a silent drop would ship a definition missing the user's field.
    for (const a of injector.kpiAliasFields) {
      if (seen.has(a.name)) {
        throw new Error(
          `Dashboard '${name}': the KPI target alias '${a.name}' (for a target column of dataset '${a.datasetId}') repeats the name of a calculated field another dataset emits; the service refuses a repeated CalculatedField name, so change that column's friendly name or the field's name`,
        );
      }
      seen.add(a.name);
      calcFields.push({ dataSetIdentifier: a.datasetId, name: a.name, expression: a.expression });
    }
    // The dashboard's fields in dependency order within each dataset, as the datasets' fields are.
    const dashboardOrdered = topologicalSort(
      spec.calculatedFields.map((cf) => ({
        def: cf,
        datasetId: specs[calcDs[cf.name]].identifier,
      })),
    );
    for (const { def: cf, datasetId } of dashboardOrdered) {
      if (seen.has(cf.name)) {
        throw new Error(
          `Dashboard '${name}': calculated field '${cf.name}' repeats the name of a field the datasets or the KPI target aliases emit; the service refuses a repeated CalculatedField name, so rename one of them`,
        );
      }
      seen.add(cf.name);
      calcFields.push(CalcFields.calculatedField(cf, datasetId));
    }
    CalcFields.checkParameters(calcFields, [...parameterNames], name);
    const columnConfigurations: ColumnConfiguration[] = [];
    for (const n of names) {
      for (const c of [...specs[n].columns, ...specs[n].calculatedFields]) {
        if (c.format) {
          // by raw name: the column the definition references
          columnConfigurations.push(
            Formats.columnConfiguration(c.name, specs[n].identifier, c.format),
          );
        }
      }
    }
    // Controls onto the sheets, a control-layout element that names no control refused, then the cross-dashboard control checks.
    // Every sheet's filter control ids are read first, so a parameter control on an earlier sheet meets one on a later sheet.
    const filterControlSheets: Record<string, string> = {};
    for (const key of Object.keys(sheets)) {
      for (const fc of filters.sheetControls[key] ?? []) {
        const id = filterControlIdOf(fc);
        if (id) {
          filterControlSheets[id] = key;
        }
      }
    }
    const seenParamControls: Record<string, { sheet: string; param?: string }> = {};
    const finalSheets: SheetDefinition[] = [];
    for (const [key, sheet] of Object.entries(sheets)) {
      const def = labeled[key];
      const filterControls = filters.sheetControls[key] ?? [];
      const parameterControls = [
        ...(filters.sheetParameterControls[key] ?? []),
        ...(sheet.parameterControls ?? []),
      ];
      const valid = new Set<string>(
        [
          ...filterControls.map(filterControlIdOf),
          ...parameterControls.map((c) => controlIdOf(c).id),
        ].filter((x): x is string => !!x),
      );
      for (const pc of parameterControls) {
        const { id, param } = controlIdOf(pc);
        if (!id) {
          continue;
        }
        if (has(filterControlSheets, id)) {
          const where =
            filterControlSheets[id] === key
              ? 'on the same sheet'
              : `on sheet '${filterControlSheets[id]}'`;
          throw new Error(
            `Dashboard '${name}': parameter control id '${id}' on sheet '${key}' is also a filter control id ${where}; the service rejects a control id used twice.`,
          );
        }
        if (has(seenParamControls, id)) {
          const prior = seenParamControls[id];
          // the id is one both parameters' generated ids equal, not an id an author gave a control
          if (
            prior.param !== undefined &&
            param !== undefined &&
            prior.param !== param &&
            id === ParamBuilder.controlId(prior.param, prior.sheet) &&
            id === ParamBuilder.controlId(param, key)
          ) {
            throw new Error(
              `Dashboard '${name}': parameter control id '${id}' is produced by parameter '${prior.param}' on sheet '${prior.sheet}' and by parameter '${param}' on sheet '${key}': a generated id lowercases the parameter name and turns '_' into '-', so the two names give one id. Rename one parameter, or give its control an id of its own.`,
            );
          }
          throw new Error(
            `Dashboard '${name}': parameter control id '${id}' is used on sheet '${prior.sheet}' and again on sheet '${key}'; the service rejects a repeated ParameterControlId.`,
          );
        }
        seenParamControls[id] = { sheet: key, param };
        if (param && !parameterNames.has(param)) {
          throw new Error(
            `Dashboard '${name}': sheet '${key}' control '${id}' reads parameter '${param}', which the dashboard does not declare (declared: ${JSON.stringify([...parameterNames].sort())}).`,
          );
        }
      }
      const layouts = (sheet.sheetControlLayouts ?? []).filter((l) => {
        const grid = l.configuration.gridLayout;
        if (!grid) {
          throw new Error(
            `Dashboard '${name}': sheet '${key}' has a control layout that is not a grid layout; only a grid layout can place controls here`,
          );
        }
        const orphans = grid.elements.map((e) => e.elementId).filter((id) => !valid.has(id));
        if (orphans.length) {
          throw new Error(
            `Dashboard '${name}': the control layout of sheet '${key}' places ${orphans.map((o) => `'${o}'`).join(', ')}, which ${orphans.length === 1 ? 'is' : 'are'} no control on that sheet (its controls: ${JSON.stringify([...valid].sort())}); name a control the sheet has, or remove the element`,
          );
        }
        return grid.elements.length > 0;
      });
      finalSheets.push({
        ...def,
        filterControls: filterControls.length ? filterControls : undefined,
        parameterControls: parameterControls.length ? parameterControls : undefined,
        sheetControlLayouts: layouts.length ? layouts : undefined,
      });
    }
    // A parameter-bound filter writes no control of its own, so the parameter must be set by something: a control on
    // some sheet (the filter's own, another filter's, or a declared parameter's) or a default of its own.
    const controlled = new Set(
      Object.values(seenParamControls)
        .map((c) => c.param)
        .filter((p): p is string => p !== undefined),
    );
    for (const n of names) {
      for (const f of specs[n].filters) {
        if (!f.parameter || controlled.has(f.parameter)) {
          continue;
        }
        const p = paramSpecs.find((x) => x.name === f.parameter);
        const hasDefault =
          p !== undefined &&
          (p.defaultValue !== undefined ||
            (p.defaultValues?.length ?? 0) > 0 ||
            p.defaultExpression !== undefined ||
            p.defaultFromColumn !== undefined ||
            p.dynamic !== undefined);
        if (!hasDefault) {
          throw new Error(
            `Dashboard '${name}': the filter on '${f.column}' of dataset '${n}' is bound to parameter '${f.parameter}', which has no control and no default, so nothing can set it and the filter would never change. Give the filter a control, declare the parameter with a control (ParameterSpec.control), or give the parameter a default.`,
          );
        }
      }
    }
    const definition: DashboardVersionDefinition = {
      dataSetIdentifierDeclarations: names.map((n) => ({
        identifier: specs[n].identifier,
        dataSetArn: options.dataSetArns?.[n] ?? `\${cfq:dataset:${specs[n].identifier}}`,
      })),
      sheets: finalSheets,
      filterGroups: filterGroups.length ? filterGroups : undefined,
      parameterDeclarations: parameters.length ? parameters : undefined,
      calculatedFields: calcFields.length ? calcFields : undefined,
      columnConfigurations: columnConfigurations.length ? columnConfigurations : undefined,
    };
    return {
      name,
      definition,
      formulaPayload: payload,
      formulaFileName,
      sheets: Object.values(sheets),
    };
  }
  /** Every dashboard the family declares, one output each, in the sorted order of `dashboardNames`, `options` reaching every buildDashboard call. Each build works on its own dataset copies, so the outputs are independent of their order. Named toDashboards, never build: jsii forbids a member named build, JSII5016. */
  public toDashboards(options: FamilyDashboardOptions = {}): FamilyDashboardOutput[] {
    return this.dashboardNames.map((n) => this.buildDashboard(n, options));
  }

  /**
   * A dashboard field is emitted under its name, so the name must be new: not another dashboard field's, and not a column,
   * joined column, dataset calculated field or analysis-level calculated field of the dataset it resolves to (that dataset
   * emits the name already, and `field(name)` would find the column while the definition shipped the field). A field that
   * reads its own name is reported as that, unless the name is already taken, when the taken name is the cause: the
   * `{name}` it reads is then the dataset's field. A name two fields put on different datasets is refused earlier, by
   * checkRepeatedDashboardFields. Every offender is named in one error.
   */
  private checkDashboardFieldNames(
    dashboardName: string,
    spec: DashboardSpec,
    view: DatasetsView,
    calcDs: Record<string, string>,
  ): void {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const cf of spec.calculatedFields) {
      const ds = view[calcDs[cf.name]];
      const reads = ExpressionTokens.columnReferences(cf.expression).includes(cf.name);
      const readsNote = reads
        ? ` (its expression reads {${escapeName(cf.name)}}, which is that dataset's field, not the dashboard field itself)`
        : '';
      const ownsColumn = [...ds.columns, ...ds.joinedColumns, ...ds.datasetCalculatedFields].some(
        (c) => c.name === cf.name,
      );
      const ownsField = ds.calculatedFields.some((c) => c.name === cf.name);
      if (ownsColumn) {
        problems.push(
          `'${cf.name}' repeats the name of an output column of dataset '${ds.name}'${readsNote}`,
        );
      } else if (ownsField) {
        problems.push(
          `'${cf.name}' repeats the name of a calculated field of dataset '${ds.name}'${readsNote}`,
        );
      } else if (reads) {
        problems.push(
          `'${cf.name}' reads itself ({${escapeName(cf.name)}}); a field cannot read its own value, so read a column or another field`,
        );
      }
      const key = JSON.stringify([cf.name, ds.name]);
      if (seen.has(key)) {
        problems.push(`'${cf.name}' is declared more than once on dataset '${ds.name}'`);
      }
      seen.add(key);
    }
    if (problems.length) {
      throw new Error(
        `Dashboard '${dashboardName}': ${problems.length} calculated field(s) cannot be emitted under their name: ${problems.join('; ')}. A field is emitted under its name, so give it a name no column or other field of its dataset has.`,
      );
    }
  }

  /**
   * A dashboard-level field resolves its `{reference}`s against the dataset it belongs to (resolveCalcFieldDatasets): that
   * dataset's output names (columns, joined columns, dataset calculated fields), its calculated fields, and the dashboard's other
   * fields on the same dataset, each by NAME; a friendly name resolves nothing, and a field of another dataset resolves nothing.
   * DatasetDefinition.checkCalculatedFieldReferences covers the datasets' own fields only, so without this the dashboard's fields
   * were never checked and a bad reference shipped to the service. Runs before any sheet is generated.
   */
  private checkDashboardFieldReferences(
    dashboardName: string,
    spec: DashboardSpec,
    view: DatasetsView,
    calcDs: Record<string, string>,
  ): void {
    const problems: string[] = [];
    for (const cf of spec.calculatedFields) {
      const ds = view[calcDs[cf.name]];
      const available = new Set(
        [
          ...ds.columns,
          ...ds.joinedColumns,
          ...ds.datasetCalculatedFields,
          ...ds.calculatedFields,
        ].map((c) => c.name),
      );
      for (const other of spec.calculatedFields) {
        if (other.name !== cf.name && calcDs[other.name] === calcDs[cf.name]) {
          available.add(other.name);
        }
      }
      const bad = [
        ...new Set(
          ExpressionTokens.columnReferences(cf.expression).filter((r) => !available.has(r)),
        ),
      ];
      if (bad.length) {
        problems.push(`'${cf.name}' reads ${bad.map((b) => `{${escapeName(b)}}`).join(', ')}`);
      }
    }
    if (problems.length) {
      throw new Error(
        `Dashboard '${dashboardName}': ${problems.length} calculated field(s) read a reference its dataset cannot resolve: ${problems.join('; ')}. A dashboard field resolves references against the dataset it belongs to: its output columns, its calculated fields and the dashboard's other fields on it, each by name (never a friendly name, which is a display label).`,
      );
    }
  }

  /** A MIN({column}) or MAX({column}) default must name exactly one of the dashboard's datasets (by identifier or name) and one of that dataset's own output columns; a calculated field of the analysis is refused, as the service refuses it at creation. */
  private checkRollingDateDefaults(
    dashboardName: string,
    parameters: ParameterDeclaration[],
    specs: Record<string, DatasetSpec>,
    paramSpecs: ParameterSpec[],
  ): void {
    const problems: string[] = [];
    for (const p of parameters) {
      const decl = p.dateTimeParameterDeclaration;
      const rolling = decl?.defaultValues?.rollingDate;
      const column = rolling ? RollingDate.column(rolling.expression) : undefined;
      if (!decl || !rolling || column === undefined) {
        continue;
      }
      // the declaration already holds an identifier, so it is matched against identifiers only; the message names the value the user wrote
      const written =
        paramSpecs.find((s) => s.name === decl.name)?.defaultDataset ?? rolling.dataSetIdentifier;
      const matches = rolling.dataSetIdentifier
        ? Object.keys(specs).filter((n) => specs[n].identifier === rolling.dataSetIdentifier)
        : [];
      if (matches.length !== 1) {
        const where = matches.length
          ? `matches ${matches.length} of the dashboard's datasets by name or identifier: ${this.describeMatches(rolling.dataSetIdentifier!, matches)}`
          : `is not one of the dashboard's datasets ${JSON.stringify(Object.keys(specs).sort())}`;
        problems.push(
          `parameter '${decl.name}' defaults to '${rolling.expression}' of dataset '${written}', which ${where}`,
        );
        continue;
      }
      const ds = specs[matches[0]];
      // the dataset's output names are its raw names
      const own = new Set([
        ...ds.columns.map((c) => c.name),
        ...ds.joinedColumns.map((c) => c.name),
        ...ds.datasetCalculatedFields.map((c) => c.name),
      ]);
      if (!own.has(column)) {
        problems.push(
          `parameter '${decl.name}' defaults to '${rolling.expression}', and '${column}' is not a column of dataset '${matches[0]}' (a rolling date reads the dataset's own columns, never a calculated field of the analysis)`,
        );
      }
    }
    if (problems.length) {
      throw new Error(
        `Dashboard '${dashboardName}': the service refuses a MIN({column}) or MAX({column}) default whose dataset or column it cannot find: ${problems.join('; ')}.`,
      );
    }
  }
}
