// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { loadDocuments, Overrides } from '../../src/load';
import { RegistrySchema, SchemaNode } from '../../src/types';

/** An overrides.json with nothing in it: the oneOf rows judge the schemas as written. */
export const NO_OVERRIDES: Overrides = { add: {}, patch: {} };

/**
 * The message of what loading the definition `Odd` throws, or an empty string when it loads. `extra` holds the definitions `Odd`
 * refers to, loaded beside it: a `$ref` to a definition that is not there is refused too, and the order the loader makes its refusals
 * in decides which one a definition with both a bad oneOf and a dangling `$ref` gets. A row about the oneOf of a definition that has
 * references gives their targets, so it does not rest on that order.
 */
export function refusalOfOdd(odd: SchemaNode, extra: Record<string, SchemaNode> = {}): string {
  const schema: RegistrySchema = {
    typeName: 'AWS::QuickSight::Gadget',
    description: 'A resource for the oneOf rows.',
    additionalProperties: false,
    primaryIdentifier: ['/properties/GadgetId'],
    properties: { GadgetId: { type: 'string' } },
    definitions: { ...extra, Odd: odd },
  };
  try {
    loadDocuments([{ short: 'Gadget', typeName: schema.typeName, schema }], NO_OVERRIDES, []);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return '';
}

/**
 * What every refusal of a definition oneOf says before it gives its reason: the definition, the resource whose schema holds it
 * (Gadget, the one `refusalOfOdd` loads) and both shapes a oneOf may take.
 */
const REFUSAL_FRAME: readonly string[] = [
  'definition "Odd" in Gadget: oneOf is supported in two shapes only',
  '(A) an object whose branches are each { required: [<member>] }',
  '(B) a definition that is only a oneOf of closed single-member objects',
];

/**
 * What the refusal of `Odd` says it does differently: the words after "this one". A refusal that does not name the definition and both
 * shapes, or gives no reason, or a definition that loads, throws here, so a row that compares the reason compares it in a refusal of
 * the right kind. `extra` is what `refusalOfOdd` takes: the definitions `Odd` refers to.
 */
export function reasonOf(odd: SchemaNode, extra: Record<string, SchemaNode> = {}): string {
  const message = refusalOfOdd(odd, extra);
  const missing = REFUSAL_FRAME.filter((part) => !message.includes(part));
  if (missing.length > 0) {
    throw new Error(
      `the refusal of Odd lacks ${JSON.stringify(missing)}: ${JSON.stringify(message)}`,
    );
  }
  const at = message.indexOf('; this one ');
  if (at < 0) {
    throw new Error(
      `the refusal of Odd gives no reason after "; this one ": ${JSON.stringify(message)}`,
    );
  }
  return message.slice(at + '; this one '.length);
}
