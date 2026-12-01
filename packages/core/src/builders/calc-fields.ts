// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ExpressionTokens } from '../expr';
import { awsNameNote, escapeName } from '../expr/tokens';
import type { CalculatedField } from '../generated';
import type { CalculatedFieldDef } from './dataset-definition';
import { FilterBuilder } from './filter-builder';
import type { DatasetView } from './filter-builder';

/** A calculated field with the dataset identifier it is emitted for; the sort's unit (a named struct, not a tuple). */
export interface SortableField {
  readonly def: CalculatedFieldDef;
  readonly datasetId: string;
}

/** The sort's map key: a field name is unique within one dataset, so the pair identifies a field. */
function sortKey(name: string, datasetId: string): string {
  return JSON.stringify([name, datasetId]);
}

/**
 * Dependencies before dependents, within one dataset, by each field's name (the name it is emitted under; a friendly name is a
 * label and makes no dependency); references inside string literals make no dependency. Fields with no dependency keep name
 * order; a cycle (a field reading itself included) is refused, naming one cycle. A file export for the family builder and the tests: not a member of
 * CalcFields, which the barrel exports and whose members must be jsii-valid (no tuples).
 */
export function topologicalSort(defs: SortableField[]): SortableField[] {
  const byKey = new Map(defs.map((e) => [sortKey(e.def.name, e.datasetId), e] as const));
  const keys = [...byKey.keys()].sort();
  const deps = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>(keys.map((k) => [k, 0]));
  for (const k of keys) {
    const { def, datasetId } = byKey.get(k)!;
    const set = new Set<string>();
    for (const ref of ExpressionTokens.columnReferences(def.expression)) {
      const rk = sortKey(ref, datasetId);
      if (byKey.has(rk)) {
        set.add(rk);
      }
    }
    deps.set(k, set);
    inDegree.set(k, set.size);
  }
  const queue = keys.filter((k) => inDegree.get(k) === 0);
  const out: string[] = [];
  while (queue.length) {
    queue.sort();
    const node = queue.shift()!;
    out.push(node);
    for (const k of keys) {
      if (deps.get(k)!.has(node)) {
        inDegree.set(k, inDegree.get(k)! - 1);
        if (inDegree.get(k) === 0) {
          queue.push(k);
        }
      }
    }
  }
  if (out.length < keys.length) {
    const done = new Set(out);
    throw new Error(
      `Calculated fields form a dependency cycle: ${findCycle(
        deps,
        byKey,
        keys.filter((k) => !done.has(k)),
      ).join(
        ' -> ',
      )}. A field cannot read itself, directly or through other fields; break the cycle by reading a column instead.`,
    );
  }
  return out.map((k) => byKey.get(k)!);
}

/**
 * One actual cycle among the fields the sort could not place, each field named with its dataset, the first repeated at the
 * end. The stuck set also holds fields that merely depend on a cycle, so the walk starts at the first stuck key and follows
 * stuck dependencies until a key repeats. Every stuck key has a stuck dependency (its in-degree never reached zero because a
 * dependency was never placed), so each step is defined and the walk ends within as many steps as there are stuck keys.
 */
function findCycle(
  deps: Map<string, Set<string>>,
  byKey: Map<string, SortableField>,
  stuck: string[],
): string[] {
  const stuckSet = new Set(stuck);
  const walked: string[] = [];
  let cur = [...stuck].sort()[0];
  while (!walked.includes(cur)) {
    walked.push(cur);
    cur = [...deps.get(cur)!].sort().find((d) => stuckSet.has(d))!;
  }
  const cycle = [...walked.slice(walked.indexOf(cur)), cur];
  const label = (k: string): string => {
    const e = byKey.get(k)!;
    return `'${e.def.name}' (dataset '${e.datasetId}')`;
  };
  return cycle.map(label);
}

/** The barrel exports this class, so every member is jsii-valid: structs, classes, primitives, arrays and string-keyed maps only. */
export class CalcFields {
  /** A field is emitted under its name, with its expression as written: references are raw column names and other fields' names; the friendly name is the label the LabelInjector applies. */
  public static calculatedField(
    definition: CalculatedFieldDef,
    datasetId: string,
  ): CalculatedField {
    return {
      dataSetIdentifier: datasetId,
      name: definition.name,
      expression: definition.expression,
    };
  }

  /** Every dataset's calculated fields plus the OR-group and unified multi-dataset filter fields, in dependency order. No rename of references: the dataset outputs its raw column names and the expressions were written against them. */
  public static fromDatasets(datasets: Record<string, DatasetView>): CalculatedField[] {
    const defs: SortableField[] = [];
    for (const n of Object.keys(datasets).sort()) {
      for (const cf of datasets[n].calculatedFields) {
        defs.push({ def: { ...cf }, datasetId: datasets[n].identifier });
      }
    }
    for (const og of FilterBuilder.orGroupCalculatedFields(datasets)) {
      defs.push({ def: og.field, datasetId: og.identifier });
    }
    const transforms = FilterBuilder.multiDatasetFilterTransforms(datasets);
    for (const n of Object.keys(transforms).sort()) {
      if (datasets[n]) {
        for (const t of transforms[n]) {
          defs.push({ def: t, datasetId: datasets[n].identifier });
        }
      }
    }
    return topologicalSort(defs).map((e) => CalcFields.calculatedField(e.def, e.datasetId));
  }

  /** Refuse any field that reads a `${parameter}` (outside string literals) the dashboard does not declare; every such field is named in one error. `declared` is a string[] (jsii has no Set). */
  public static checkParameters(
    fields: CalculatedField[],
    declared: string[],
    dashboardName?: string,
  ): void {
    const known = new Set(declared);
    const problems: string[] = [];
    // An aws: name keeps its ${aws:name} spelling and carries the note that no declaration can hold it.
    const spelled = (p: string): string => {
      const note = awsNameNote(p);
      return '${' + escapeName(p) + '}' + (note ? ` (${note})` : '');
    };
    // Whether the failure reads a name a declaration can hold, and whether it reads an aws: name, which none can: the advice to
    // declare is given only for the first, and an aws: name is told it cannot be declared.
    let declarable = false;
    let aws = false;
    for (const f of fields) {
      const undeclared = [...new Set(ExpressionTokens.parameterReferences(f.expression))]
        .filter((p) => !known.has(p))
        .sort();
      if (undeclared.length) {
        problems.push(`'${f.name}' reads ${undeclared.map(spelled).join(', ')}`);
        for (const p of undeclared) {
          if (awsNameNote(p) === undefined) declarable = true;
          else aws = true;
        }
      }
    }
    if (problems.length) {
      const who = dashboardName ? `Dashboard '${dashboardName}'` : 'The dashboard';
      const declaredText = known.size ? JSON.stringify([...known].sort()) : 'none';
      const advice = declarable
        ? `Declare the parameter on the dashboard or a dataset, or stop reading it${aws ? ' (an aws: name cannot be declared)' : ''}.`
        : 'An aws: name cannot be declared; stop reading it.';
      throw new Error(
        `${who}: ${problems.length} calculated field(s) read a parameter the dashboard does not declare: ${problems.join('; ')}. Declared parameters: ${declaredText}. ${advice}`,
      );
    }
  }

  private constructor() {}
}
