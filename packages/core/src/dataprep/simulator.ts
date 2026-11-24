// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionTypeError } from '../errors';
import { ParameterSchema, TypeInference } from '../expr';
import type { TransformOperation } from '../generated';
import type { ColumnSchema, RuleFinding, TableSchema } from '../types';
import { RuleSeverity } from '../types';
import { DataPrepVersion } from './contract';
import type { IDataPrep } from './contract';
import { StepRefusal } from './refusal';
import type { DataPrepRefusal } from './refusal';
import { SchemaState } from './schema-state';
import { StepContext } from './step-context';
import { assertRightTable } from './v2/builder';
import { DataPrepV2 } from './v2/dataprep-v2';
import type { DataPrepV2Join } from './v2/join';
import { applyV2Step, operationKind, v2StepName } from './v2/rules/apply-step';
import { importSchema } from './v2/rules/import-promotes-boolean';
import { applyV2Join } from './v2/rules/join';
import { DataPrepV3 } from './v3/dataprep-v3';
import { applyV3Step } from './v3/rules/apply-step';

export type { DataPrepRefusal } from './refusal';

/**
 * `schema` is `[]` whenever `refusedAt` is set: a refused chain has no output schema, and the DataSet construct throws on
 * `refusedAt`. Whenever `refusedAt` is set, `findings` ends with the matching finding, an ERROR whose ruleId is
 * `refusedAt.ruleId`, path `dataprep/<refusedAt.stepId>` and message `refusedAt.message`, and nothing follows it.
 * `refused` below is the one place a refusal becomes a result: it pushes that finding last and returns at once, so the
 * guarantee holds at every refusal site, and `DataSet.validate()` reads the LAST ERROR match instead of searching for the
 * refusal elsewhere.
 */
export interface SimulationResult {
  readonly schema: ColumnSchema[];
  readonly findings: RuleFinding[];
  readonly refusedAt?: DataPrepRefusal;
}

/** What a simulation run may be given: the dataset parameters the expressions read, and the v3 source bindings. */
export interface SimulatorOptions {
  /** Dataset parameters the expressions may reference (`parameters`, not `params`: a C# reserved word). */
  readonly parameters?: ParameterSchema[];
  /**
   * The TableSchema of the source tables the input does not cover, keyed differently per chain version. For a v3 chain the key
   * is the SOURCE TABLE ID (the key of the SourceTableMap entry), never the physicalTableId: the construct finds the one
   * `DataPrepV3.sources` entry whose `physicalTableId` equals its own and passes `{ [thatSourceTableId]: props.table }`, or
   * passes no sources member when no entry matches. For a v2 chain the key is the PHYSICAL TABLE ID of a join's right side
   * (`DataPrepV2Join.right.physicalTableId`), which is what a chain rebuilt by `fromJson` carries for a right side whose
   * columns the JSON did not hold. Every key is read as an own property, so a table named `constructor` is an ordinary entry.
   */
  readonly sources?: { [sourceTableId: string]: TableSchema };
  /**
   * The PHYSICAL source the `input` TableSchema binds to in a v3 chain, named by the `physicalTableId` of exactly one physical
   * source of the SourceTableMap and matched on that member, never on a map key. When the SourceTableMap holds no physical
   * source (a parent-only chain) the value is unbound, not matched and not refused.
   */
  readonly inputSource?: string;
}

/**
 * Where a refusal was caught: the element's index and kind for the DataPrepRefusal, and the step id the site stands at.
 * For a StepRefusal the record's `stepId` and the finding path are formed from one value, the thrown refusal's own `step`,
 * so `site.step` is read only on the ExpressionTypeError path, where no StepRefusal carries one.
 */
interface RefusalSite {
  readonly stepIndex: number;
  readonly kind?: string;
  readonly step: string;
}

const PATH = 'dataprep';

/**
 * The v2 join as the join rule reads it: a right side that carries no columns (a chain rebuilt from JSON) takes its TableSchema
 * from `options.sources` under its physicalTableId, an own-property read so a table named `constructor` finds a schema only when
 * one was given; a right side that already carries columns (a builder-built chain) keeps them, whatever the options hold. A right
 * side that carries no columns and has no schema under its id, or whose schema carries no columns either, is REFUSED at the
 * join (CFQ-DATAPREP-014, naming the table). A right side that holds no table at all takes the schema under its id the same way, and
 * with none is a shape refusal (CFQ-DATAPREP-005): the simulator never judges a join against an empty schema, which would report the
 * join's own key as missing or pass the join with the right side's columns absent from the output. A schema entry whose
 * `columns` is not an array (a JSON caller's `null` or a missing member) names no columns either, and is refused the same way.
 * Everything after the table id in the message is the caller's explanation (see `simulatorWithSchemaExplanation`): the default
 * speaks to a caller that fills `options.sources`, and a construct that fills nothing of the kind says what it can fix.
 */
function rightSideWithSchema(
  join: DataPrepV2Join,
  sources: { [sourceTableId: string]: TableSchema } | undefined,
  index: number,
  explain: SchemaExplanation,
): DataPrepV2Join {
  const id = join.right.physicalTableId;
  // An own key that holds undefined (or null) names no schema, the same as a missing key.
  const given = sources !== undefined && Object.hasOwn(sources, id) ? sources[id] : undefined;
  const held = join.right.table;
  if (held === undefined || held === null) {
    // A side that holds no table takes the schema the caller supplied for it, consulted first; with none it is a shape refusal.
    if (
      given === undefined ||
      given === null ||
      !Array.isArray(given.columns) ||
      given.columns.length === 0
    ) {
      assertRightTable(join.right, `join-${index}`);
    }
    return { ...join, right: { ...join.right, table: given! } };
  }
  if (held.columns.length > 0) {
    return join;
  }
  if (
    given === undefined ||
    given === null ||
    !Array.isArray(given.columns) ||
    given.columns.length === 0
  ) {
    throw new StepRefusal(
      'CFQ-DATAPREP-014',
      `join-${index}`,
      `no columns are known for the right side '${id}' of this join: ${explain(id)}`,
    );
  }
  return { ...join, right: { ...join.right, table: given } };
}

/**
 * What is wrong with `options.sources`, or undefined when it is usable. An entry that holds undefined or null names no schema
 * and is left to the join or import that would have read it. Any other entry must be an object whose `columns` is an array of
 * objects that each have a string `name`; the first one that is not is named by its key.
 */
function sourcesProblem(sources: SimulatorOptions['sources'] | null): string | undefined {
  if (sources === undefined || sources === null) return undefined;
  if (typeof sources !== 'object') {
    return 'options.sources must be an object keyed by table id, each entry a schema with a columns list';
  }
  for (const [key, entry] of Object.entries(sources as { [key: string]: unknown })) {
    if (entry === undefined || entry === null) continue;
    const columns =
      typeof entry === 'object' ? (entry as { columns?: unknown }).columns : undefined;
    if (!Array.isArray(columns)) {
      return `options.sources entry '${key}' is not a schema with a columns list: columns must be an array of columns`;
    }
    for (const column of columns as unknown[]) {
      const name =
        typeof column === 'object' && column !== null
          ? (column as { name?: unknown }).name
          : undefined;
      if (typeof name !== 'string') {
        return `options.sources entry '${key}' has a column that is not an object with a string name`;
      }
    }
  }
  return undefined;
}

/** What a refusal of a join with no known right-side schema says after the table id: the caller's own text for that id. */
type SchemaExplanation = (physicalTableId: string) => string;

/** The explanation for a direct simulator caller, who supplies schemas through `options.sources`. */
const DEFAULT_SCHEMA_EXPLANATION: SchemaExplanation = () =>
  'its table carries no columns and options.sources has no schema with columns under that physicalTableId; give that physicalTableId a schema with columns, or build the chain with a right table that carries its columns';

/** The explanation per simulator made by `simulatorWithSchemaExplanation`; a WeakMap keeps it off the jsii-visible class. */
const SCHEMA_EXPLANATIONS = new WeakMap<DataPrepSimulator, SchemaExplanation>();

/**
 * A simulator whose join refusal for a right side with no known schema carries the caller's own explanation after the table id
 * (DataSet words it for a construct, where `options.sources` is not the caller's to fill, and tells an empty `table` from a
 * right side that was never given columns). TypeScript-only: not re-exported by the barrel, so no jsii-visible member is added
 * to DataPrepSimulator or SimulatorOptions.
 */
export function simulatorWithSchemaExplanation(explain: SchemaExplanation): DataPrepSimulator {
  const simulator = new DataPrepSimulator();
  SCHEMA_EXPLANATIONS.set(simulator, explain);
  return simulator;
}

/**
 * Walks a chain against an input schema. Steps run in order, each reading the schema the previous one left (v2:
 * DataTransforms array order, implied by API_ProjectOperation.html; one exception is measured (MEAS-1), a projection that lists
 * the name a later rename of the same list introduces; v3: Source.TransformOperationId
 * chaining). The first refusal ends the walk.
 */
export class DataPrepSimulator {
  private readonly inference = new TypeInference();

  public run(
    input: TableSchema,
    chain: IDataPrep,
    options: SimulatorOptions = {},
  ): SimulationResult {
    const params = options.parameters ?? [];
    // Checked once for both versions, before any step reads a schema: a malformed entry is a refusal naming its key, not a TypeError.
    const malformed = sourcesProblem(options.sources);
    if (malformed !== undefined) {
      const refusal = new StepRefusal('CFQ-DATAPREP-014', 'chain', malformed);
      return this.refused(refusal, [], { stepIndex: -1, kind: 'chain', step: 'chain' });
    }
    if (chain.version === DataPrepVersion.V2 && chain instanceof DataPrepV2) {
      return this.runV2(input, chain, params, options);
    }
    if (chain.version === DataPrepVersion.V3 && chain instanceof DataPrepV3) {
      return this.runV3(input, chain, params, options);
    }
    // IDataPrep is a public behavioral interface; an implementation that is not one of this package's two classes has no steps to walk.
    const foreign = new StepRefusal(
      'CFQ-DATAPREP-016',
      'chain',
      `the chain is not a DataPrepV2 or DataPrepV3 of this package (version '${String(chain.version)}'); the simulator walks those two classes only`,
    );
    return this.refused(foreign, [], { stepIndex: -1, kind: 'chain', step: 'chain' });
  }

  private runV3(
    input: TableSchema,
    prep: DataPrepV3,
    params: ParameterSchema[],
    options: SimulatorOptions,
  ): SimulationResult {
    const findings: RuleFinding[] = [];
    const states = new Map<string, SchemaState>();
    // A refusal of the chain's binding, not of a step: stepIndex -1, the stepId `chain`, path dataprep/chain.
    const chainRefusal = (message: string): SimulationResult =>
      this.refused(new StepRefusal('CFQ-DATAPREP-014', 'chain', message), findings, {
        stepIndex: -1,
        kind: 'chain',
        step: 'chain',
      });
    // A parent source whose lowered InputColumns is EMPTY (a dataSetArn entry the builder admitted without inputColumns) gives the
    // chain no schema to read: a refusal of the chain, not of its import step, judged before the walk.
    for (const [key, source] of Object.entries(prep.sources)) {
      if (source.dataSet !== undefined && source.dataSet.inputColumns.length === 0) {
        return chainRefusal(
          `parent source '${key}' carries no InputColumns, so no schema is known for it; a dataSetArn parent needs inputColumns (an external parent's columns are known to nobody else)`,
        );
      }
    }
    // Which physical source `input` is: the ONE physical source whose physicalTableId equals options.inputSource, matched on the
    // source's physicalTableId and NEVER on a SourceTableMap key (the DataSet construct passes its own physicalTableId, `main`,
    // while the author's key may be `orders`); with no inputSource, the chain's single physical source. Never input.name (an ORM
    // table name, not a source id) and never registration order. A chain with ZERO physical sources (parent-only) treats
    // inputSource as UNBOUND whatever it says: `input` binds to nothing, the value is neither matched nor refused, and the
    // parents' lowered InputColumns carry the schema, which CFQ-DATAPREP-020 judges at their imports.
    const physical = Object.keys(prep.sources).filter(
      (k) => prep.sources[k].physicalTableId !== undefined,
    );
    let inputKey: string | undefined;
    if (physical.length === 0) {
      inputKey = undefined;
    } else if (options.inputSource !== undefined) {
      const matches = physical.filter(
        (k) => prep.sources[k].physicalTableId === options.inputSource,
      );
      if (matches.length !== 1) {
        const listed =
          physical.map((k) => `${k} -> ${prep.sources[k].physicalTableId}`).join(', ') || 'none';
        return chainRefusal(
          `options.inputSource '${options.inputSource}' is the physicalTableId of ${matches.length === 0 ? 'no' : String(matches.length)} physical source table of the chain (physical sources, key -> physicalTableId: ${listed}); it is matched on physicalTableId, never on a SourceTableMap key, and a ParentDataSet source has none`,
        );
      }
      inputKey = matches[0];
    } else if (physical.length > 1) {
      return chainRefusal(
        `the chain registers ${physical.length} physical source tables (${physical.join(', ')}); name the one the input schema binds to with options.inputSource, its physicalTableId`,
      );
    } else {
      inputKey = physical[0];
    }
    // A caller-supplied schema for the input's source wins; `input` fills the gap only. The table has no prototype and takes the
    // caller's OWN entries only, so a source table id such as `constructor` or `toString` finds a schema only when one was given.
    const schemas: { [sourceTableId: string]: TableSchema } = Object.create(null);
    for (const [key, schema] of Object.entries(options.sources ?? {})) {
      schemas[key] = schema;
    }
    if (inputKey !== undefined && !Object.hasOwn(schemas, inputKey)) {
      schemas[inputKey] = input;
    }
    let last = new SchemaState();
    for (let i = 0; i < prep.steps.length; i++) {
      const step = prep.steps[i];
      try {
        last = applyV3Step(step, states, this.context(step.id, params), prep.sources, schemas);
        states.set(step.id, last);
      } catch (e) {
        return this.refused(e, findings, { stepIndex: i, kind: step.kind, step: step.id });
      }
    }
    // The destination is a step of the chain (the builder and the factories check it); a chain built with the public constructor
    // can still name a step that is not there, and that is a refusal of the chain, never the last step's schema in its place.
    const out = states.get(prep.destination);
    if (out === undefined) {
      return this.refused(
        new StepRefusal(
          'CFQ-DATAPREP-005',
          'chain',
          `the destination '${prep.destination}' names no step of the chain; the destination is the step whose output the dataset carries`,
        ),
        findings,
        { stepIndex: -1, kind: 'chain', step: 'chain' },
      );
    }
    return { schema: out.toColumnSchemas(), findings };
  }

  private runV2(
    input: TableSchema,
    chain: DataPrepV2,
    params: ParameterSchema[],
    options: SimulatorOptions,
  ): SimulationResult {
    const findings: RuleFinding[] = [];
    let state: SchemaState;
    try {
      state = importSchema(input.columns, 'chain');
    } catch (e) {
      // The input table is not a step of the chain (stepIndex -1), so its refusal carries the pinned stepId `chain` and the
      // path dataprep/chain; `kind` keeps `import` so a reader can tell it from a foreign chain.
      return this.refused(e, findings, { stepIndex: -1, kind: 'import', step: 'chain' });
    }
    for (let i = 0; i < chain.joins.length; i++) {
      try {
        const resolved = rightSideWithSchema(
          chain.joins[i],
          options.sources,
          i,
          SCHEMA_EXPLANATIONS.get(this) ?? DEFAULT_SCHEMA_EXPLANATION,
        );
        applyV2Join(resolved, i, state, this.context(`join-${i}`, params, i));
      } catch (e) {
        return this.refused(e, findings, { stepIndex: i, kind: 'join', step: `join-${i}` });
      }
    }
    for (let i = 0; i < chain.steps.length; i++) {
      const op = chain.steps[i];
      let step = `transform-${i}`;
      let kind: keyof TransformOperation | undefined;
      try {
        kind = operationKind(op, step);
        step = v2StepName(kind, i);
        applyV2Step(op, kind, state, this.context(step, params, i), chain.steps.slice(i + 1));
      } catch (e) {
        return this.refused(e, findings, { stepIndex: i, kind, step });
      }
    }
    // A projection may list a name that a later rename of a column it dropped introduces (measured (MEAS-1b), the one shape measured). The
    // simulator models that single direct rename: a name left pending at the end of the list is the column the schema never held.
    const unresolved = state.firstPending();
    if (unresolved !== undefined) {
      return this.refused(
        new StepRefusal(
          'CFQ-DATAPREP-001',
          unresolved.step,
          `column '${unresolved.name}' is not in the schema at this step and no later rename of a column the projection dropped introduces it (the simulator models one direct rename, measured (MEAS-1b)); available: ${state.names().join(', ')}`,
          unresolved.name,
        ),
        findings,
        { stepIndex: unresolved.index, kind: 'projectOperation', step: unresolved.step },
      );
    }
    return { schema: state.toColumnSchemas(), findings };
  }

  private context(step: string, params: ParameterSchema[], index?: number): StepContext {
    return { step, index, parameters: params, inference: this.inference };
  }

  /**
   * Turns a rule's throw into the refusal result. The schema of a refused result is EMPTY: the state at the refusal is
   * partial, and a caller that read it as the output schema would check a schema the dataset never has. Only a StepRefusal
   * and an ExpressionTypeError (TypeInference refusing an expression) are refusals; any other error is a bug in a rule and
   * is rethrown, so a test expecting a rule id cannot pass over a crash. The matching ERROR finding is pushed LAST and the
   * result returned at once. The record's stepId and the finding's path come from ONE value, the thrown refusal's own
   * `step`, so `dataprep/<refusedAt.stepId>` is the finding's path at every site.
   */
  private refused(e: unknown, findings: RuleFinding[], at: RefusalSite): SimulationResult {
    if (e instanceof StepRefusal) {
      findings.push(e.toFinding(PATH));
      return { schema: [], findings, refusedAt: e.toRefusal(at.stepIndex, e.step, at.kind) };
    }
    if (ExpressionTypeError.isExpressionTypeError(e)) {
      const message = (e as Error).message;
      findings.push({
        ruleId: 'CFQ-DATAPREP-006',
        severity: RuleSeverity.ERROR,
        path: `${PATH}/${at.step}`,
        message,
      });
      return {
        schema: [],
        findings,
        refusedAt: {
          stepIndex: at.stepIndex,
          stepId: at.step,
          kind: at.kind,
          ruleId: 'CFQ-DATAPREP-006',
          message,
        },
      };
    }
    throw e;
  }
}
