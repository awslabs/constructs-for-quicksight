// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { EMPTY_API_NAMES } from '../src/api-names';
import { emitAll } from '../src/emit';
import { buildModel } from '../src/generate-model';
import { loadDocuments } from '../src/load';
import { RegistrySchema, SchemaNode } from '../src/types';
import { emitValidators } from '../src/validate';
import { listFreeForm } from './helpers/json-members';
import { typecheck } from './helpers/typecheck';

// index.ts re-exports enums.ts, so enums.ts is a module whether or not the model has an enum. A model with none, such as one
// resource shaped like AWS::QuickSight::Flow (strings and a JSON document), gets an enums.ts whose only statement is `export {};`.
// Both rows are controls of that emitter rule.

/**
 * The generated files of a one-resource model, AWS::QuickSight::Note, whose root holds `properties`. Every member written `{}` is on
 * the json list, so it is a JSON document.
 */
function filesOf(properties: Record<string, SchemaNode>): Record<string, string> {
  const schema: RegistrySchema = {
    typeName: 'AWS::QuickSight::Note',
    additionalProperties: false,
    primaryIdentifier: ['/properties/NoteId'],
    properties: { NoteId: { type: 'string' }, ...properties },
    definitions: {},
  };
  const resources = [{ short: 'Note', typeName: schema.typeName, schema }];
  const model = buildModel(
    loadDocuments(resources, { add: {}, patch: {}, json: listFreeForm(resources) }, []),
  );
  return { ...emitAll(model, EMPTY_API_NAMES), 'validators.ts': emitValidators(model) };
}

describe('enums.ts is a module for every model', () => {
  it('writes enums.ts as an empty module for a model with no enum, and the generated files typecheck (control)', () => {
    const files = filesOf({ Name: { type: 'string', minLength: 1 }, Body: {} });
    expect(files['enums.ts']).toContain('export {};');
    expect(files['enums.ts']).not.toContain('export enum');
    expect(typecheck(files)).toEqual([]);
    // Without that statement the re-export in index.ts is what fails: the check above can see it.
    const bare = { ...files, 'enums.ts': files['enums.ts']!.replace('export {};', '') };
    expect(typecheck(bare).join('\n')).toContain('is not a module');
  });

  it('writes no empty export beside an enum (control)', () => {
    const files = filesOf({
      Name: { type: 'string' },
      Mode: { type: 'string', enum: ['ON', 'OFF'] },
    });
    expect(files['enums.ts']).toContain('export enum Mode');
    expect(files['enums.ts']).not.toContain('export {};');
    expect(typecheck(files)).toEqual([]);
  });
});
