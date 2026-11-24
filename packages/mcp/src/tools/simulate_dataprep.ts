// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import {
  DataPrepV2,
  DataPrepV3,
  DataPrepVersion,
  DataPrepSimulator,
  RuleSeverity,
} from '@cfq/core';
import type { TableSchema, SimulatorOptions } from '@cfq/core';
import { defineTool } from './types';
import { jsonObjectSchema, parameterSchemaSchema, tableSchemaSchema } from '../schemas';
import { ok } from '../result';

/**
 * The `chain` input: `version`, the string value of DataPrepVersion ('v2' | 'v3'), and `json`, the public API JSON as
 * the DataSet request spells it. v2: a LogicalTableMap value (logical table ids as keys). v3: an object holding
 * `DataPrepConfiguration` and `SemanticModelConfiguration`. The schema is closed (strictObject): the JSON sits under its
 * own key so a user-chosen logical table id can never collide with `version`. `json` is kept a shallow object on purpose:
 * the byte check runs after zod, and the bodies are validated by core's fromJson, not here, so an unknown transform
 * operation reaches fromJson and comes back as DataPrepStepError.
 */
export const chainSchema = z.strictObject({
  version: z.enum(DataPrepVersion),
  json: jsonObjectSchema,
});

/**
 * The SimulatorOptions input: dataset parameters the expressions may reference, the schemas of the v3 sources, and
 * inputSource, the physicalTableId of exactly one PHYSICAL source the input binds to in a v3 chain (matched by the
 * simulator on the source's physicalTableId, never on a map key; passed through here as given).
 */
export const simulatorOptionsSchema = z.strictObject({
  parameters: z.array(parameterSchemaSchema).optional(),
  sources: z.record(z.string().min(1), tableSchemaSchema).optional(),
  inputSource: z.string().min(1).optional(),
});

export const simulateDataprepTool = defineTool({
  name: 'simulate_dataprep',
  title: 'Simulate a DataPrep chain',
  description:
    'Runs a DataPrep v2 (a public API LogicalTableMap) or v3 (DataPrepConfiguration plus SemanticModelConfiguration) chain against an input table schema and returns the SimulationResult: the output schema, findings, and refusedAt when a step was refused. ' +
    'chain.version is "v2" or "v3"; chain.json is the public API JSON. A step the simulator cannot back with public documentation or a recorded measurement is refused, never skipped. Arguments over 5 MiB of JSON are refused. Offline; no AWS call.',
  inputSchema: z.strictObject({
    input: tableSchemaSchema,
    chain: chainSchema,
    options: simulatorOptionsSchema.optional(),
  }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ input, chain, options }) {
    const prep =
      chain.version === DataPrepVersion.V2
        ? DataPrepV2.fromJson(chain.json)
        : DataPrepV3.fromJson(chain.json);
    const result = new DataPrepSimulator().run(
      input as TableSchema,
      prep,
      options as SimulatorOptions | undefined,
    );
    // The output is the SimulationResult itself; refusedAt is present only when a step was refused.
    const body: { [key: string]: unknown } = { schema: result.schema, findings: result.findings };
    if (result.refusedAt !== undefined) body.refusedAt = result.refusedAt;
    const failed =
      result.refusedAt !== undefined ||
      result.findings.some((f) => f.severity === RuleSeverity.ERROR);
    return failed ? { ...ok(body), isError: true } : ok(body);
  },
});
