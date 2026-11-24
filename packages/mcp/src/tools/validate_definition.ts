// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import { RuleEngine, RuleSeverity } from '@cfq/core';
import type { ColumnSchema, RunDefinitionOptions } from '@cfq/core';
import { defineTool } from './types';
import { columnSchemaSchema, jsonObjectSchema, resourceTypeSchema } from '../schemas';
import { ok, failFindings } from '../result';

/** A datasetSchemas entry the tool refuses: the message names the key. Reaches the client through failError by name. */
export class InputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputValidationError';
  }
}

const columnListSchema = z.array(columnSchemaSchema);

/**
 * datasetSchemas as RunDefinitionOptions takes it, read from the raw input entry by entry over the input's OWN keys.
 * Not a z.record: zod 4.6.7's record parser skips an own `__proto__` key (`Reflect.ownKeys` loop, `__proto__` continued), so
 * a client that supplies a schema under that identifier would see it dropped silently and CFQ-DATASET-004 would flag the
 * matching placeholder as unknown. The copy is a null-prototype map, so an identifier the input never named (`constructor`,
 * `toString`, `__proto__` itself) reads undefined in the engine instead of an Object.prototype member, and assigning the
 * `__proto__` key creates a plain own property rather than re-pointing the prototype.
 */
export function readDatasetSchemas(
  raw: unknown,
): { [identifier: string]: ColumnSchema[] } | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InputValidationError(
      'datasetSchemas must be an object keyed by DataSetIdentifier, each value a list of column schemas',
    );
  }
  const out: { [identifier: string]: ColumnSchema[] } = Object.create(null);
  for (const key of Object.keys(raw)) {
    if (key.length === 0) {
      throw new InputValidationError('datasetSchemas: a DataSetIdentifier key must not be empty');
    }
    const parsed = columnListSchema.safeParse((raw as { [key: string]: unknown })[key]);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.map(String).join('.') || '(value)'}: ${issue.message}`)
        .join('; ');
      throw new InputValidationError(`datasetSchemas[${JSON.stringify(key)}]: ${detail}`);
    }
    out[key] = parsed.data;
  }
  return out;
}

export const validateDefinitionTool = defineTool({
  name: 'validate_definition',
  title: 'Validate a QuickSight definition',
  description:
    'Runs the offline rule engine over a resource definition (the API/CloudFormation definition body) and returns the findings. ' +
    'datasetSchemas, keyed by DataSetIdentifier, gives a dashboard over several datasets each its own column schema. ' +
    'Offline; no AWS call. Arguments over 5 MiB of JSON are refused.',
  inputSchema: z.strictObject({
    resourceType: resourceTypeSchema,
    resourceId: z.string().min(1),
    definition: jsonObjectSchema,
    schema: z.array(columnSchemaSchema).optional(),
    // Validated by readDatasetSchemas in the handler, entry by entry over the input's own keys (see there for why not z.record).
    datasetSchemas: z
      .unknown()
      .optional()
      .describe(
        'An object keyed by DataSetIdentifier; each value is a list of column schemas ({ name, qsType, nullable?, description? }).',
      ),
  }),
  network: 'none',
  requiresAllowApply: false,
  async handler({ resourceType, resourceId, definition, schema, datasetSchemas }) {
    const options: RunDefinitionOptions = {
      schema,
      datasetSchemas: readDatasetSchemas(datasetSchemas),
    };
    const findings = RuleEngine.standard().runDefinition(
      resourceType,
      resourceId,
      definition,
      options,
    );
    return findings.some((f) => f.severity === RuleSeverity.ERROR)
      ? failFindings(findings)
      : ok({ findings });
  },
});
