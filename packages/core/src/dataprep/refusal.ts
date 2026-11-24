// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { DataPrepStepError } from '../errors';
import { RuleFinding, RuleSeverity } from '../types';

/**
 * Where a simulation stopped: the element of the chain that was refused.
 *
 * `stepIndex` is -1 for a refusal of the chain rather than of a step; every such refusal carries
 * the `stepId` `chain`. For a v2 join it is the index in `joins`; for a v2 operation, `kind` is the
 * set TransformOperation member; for a v3 step it is the step kind as text.
 *
 * `stepId` is the refused step's id and is never empty: the finding's path is `dataprep/<stepId>`,
 * so a consumer forms it from this record alone. `message` is the step's message alone and never
 * opens with the rule id. `kind` is optional; a refusal with no kind leaves it undefined.
 */
export interface DataPrepRefusal {
  readonly stepIndex: number;
  readonly stepId: string;
  readonly kind?: string;
  readonly ruleId: string;
  readonly message: string;
}

/**
 * A DataPrep step the simulator will not pass. A rule throws it, DataPrepSimulator.run catches it
 * and turns it into one error finding plus the DataPrepRefusal record, and the simulation stops
 * there. Internal to src/dataprep/; it is not exported from the package.
 *
 * The Error's own `message` is `<ruleId> at <step>: <detail>`, the text a test's
 * `toThrow(/CFQ-DATAPREP-nnn/)` reads. The finding and the refusal record carry `detail` alone, so
 * the rule id is spelled once per record, in `ruleId`.
 */
export class StepRefusal extends Error {
  /** The step's message alone, with no rule id in front: the text of the finding and of the DataPrepRefusal. */
  public readonly detail: string;

  public constructor(
    public readonly ruleId: string,
    public readonly step: string,
    message: string,
    public readonly column?: string,
  ) {
    super(`${ruleId} at ${step}: ${message}`);
    this.name = 'StepRefusal';
    this.detail = message;
  }

  public toFinding(path: string): RuleFinding {
    return {
      ruleId: this.ruleId,
      severity: RuleSeverity.ERROR,
      path: `${path}/${this.step}`,
      message: this.detail,
    };
  }

  /** `kind` is optional and carried as given. */
  public toRefusal(stepIndex: number, stepId: string, kind?: string): DataPrepRefusal {
    return { stepIndex, stepId, kind, ruleId: this.ruleId, message: this.detail };
  }
}

/**
 * The parts DataPrepStepError's one text needs from a thrown error (fromSteps and fromJson): a
 * StepRefusal gives its own rule id, step and detail; a DataPrepStepError (what the v2 builder's
 * step methods throw) gives its own rule id, step id and cause message, so the factory re-indexes the
 * refusal to the replay position instead of the builder's; a plain Error (constructor Error, the shape
 * checks the factories' own helpers throw) is a shape refusal (CFQ-DATAPREP-005) at the step the
 * caller names, with its message as the detail; a non-Error throw is the same refusal with
 * `String(e)` as the detail. Any other Error class is rethrown unchanged: a TypeError or a
 * RangeError is a bug in a factory, never a refusal, and another module's error class
 * (InvalidDatasetIdentifierError for a source table id outside its character rule) keeps its own
 * name. A caller at a chain-level site (stepIndex -1) reads ruleId and detail only and spells
 * `chain` itself. Internal to src/dataprep/.
 */
export function refusalParts(
  e: unknown,
  step: string,
): { ruleId: string; step: string; detail: string } {
  if (e instanceof StepRefusal) {
    return { ruleId: e.ruleId, step: e.step, detail: e.detail };
  }
  if (DataPrepStepError.isDataPrepStepError(e)) {
    const err = e as DataPrepStepError;
    return { ruleId: err.ruleId, step: err.stepId, detail: err.causeMessage };
  }
  if (e instanceof Error && e.constructor === Error) {
    return { ruleId: 'CFQ-DATAPREP-005', step, detail: e.message };
  }
  if (e instanceof Error) {
    throw e;
  }
  return { ruleId: 'CFQ-DATAPREP-005', step, detail: String(e) };
}
