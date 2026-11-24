// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { TransformStep } from '../../generated';
import { StepRefusal } from '../refusal';
import { IDataPrepV3Step } from './step';

/** The one member a TransformStep sets, read as a bag of named values. */
export type StepBody = { readonly [member: string]: unknown };

/** The member a TransformStep sets and its body; a member set to null is absent (the API's "non-null" rule), and a record that is no object sets none. */
export function memberEntry(ts: TransformStep | null | undefined): [string, StepBody] | undefined {
  if (ts === null || typeof ts !== 'object') {
    return undefined;
  }
  return Object.entries(ts).find(([, v]) => v !== undefined && v !== null) as
    [string, StepBody] | undefined;
}

/**
 * The Alias a step's wire struct carries (every one of the eleven kinds has one), or undefined for a record that holds none.
 * A step whose toTransformStep() returns no object is refused as CFQ-DATAPREP-005, not read as an empty record.
 */
export function aliasOf(step: IDataPrepV3Step): string | undefined {
  const ts = step.toTransformStep();
  if (ts === null || typeof ts !== 'object') {
    throw new StepRefusal(
      'CFQ-DATAPREP-005',
      step.id,
      `step '${step.id}' returned no TransformStep record from toTransformStep(); a step returns one record with exactly one member set`,
    );
  }
  const alias = memberEntry(ts)?.[1].alias;
  return typeof alias === 'string' ? alias : undefined;
}

/**
 * The one alias check of a v3 chain, run by the builder on every added step and by the DataPrepV3 constructor on the whole list,
 * so a chain built either way is held to it. Two steps with one Alias are refused naming both: the builder requires a
 * distinct Alias per step.
 * An Alias equal to another step's id is accepted: nothing measured refuses it, and a recipe that carries one replays.
 */
export function assertDistinctAliases(steps: readonly IDataPrepV3Step[]): void {
  const shape = 'CFQ-DATAPREP-005';
  const indexOfAlias = new Map<string, number>();
  for (let i = 0; i < steps.length; i++) {
    const alias = aliasOf(steps[i]);
    if (alias === undefined) {
      continue;
    }
    const holder = indexOfAlias.get(alias);
    if (holder !== undefined) {
      throw new StepRefusal(
        shape,
        steps[i].id,
        `alias '${alias}' is used by steps '${steps[holder].id}' and '${steps[i].id}'; the builder requires a distinct Alias per step; give each step its own Alias`,
      );
    }
    indexOfAlias.set(alias, i);
  }
}
