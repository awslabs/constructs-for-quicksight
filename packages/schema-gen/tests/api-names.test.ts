// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';
import {
  ApiNames,
  ApiShapeTables,
  applyApiShape,
  applyApiShapeFromTables,
  buildApiResourceRoots,
  buildApiShapeWalk,
  buildJsonDocumentTables,
  checkApiNames,
  EMPTY_API_NAMES,
  loadApiNames,
} from '../src/api-names';
import { emitAll, emitMetadata, emitNames } from '../src/emit';
import { buildModel, Model, TypeRef } from '../src/generate-model';
import { loadSchemas } from '../src/load';
import { SchemaNode } from '../src/types';
import { FIXTURE_API_NAMES, loadFixture } from './fixtures/load-fixture';
import { tablesOfEmitted } from './helpers/emitted-tables';
import { loadGenerated } from './helpers/run-generated';

const model = buildModel(loadFixture());
const api = (patch: Partial<ApiNames>): ApiNames => ({ ...FIXTURE_API_NAMES, ...patch });

/** `name?: type` for each member of the named interface in a TypeScript text, comments and modifiers dropped. */
function interfaceShape(text: string, name: string): string[] {
  const file = ts.createSourceFile('x.ts', text, ts.ScriptTarget.ES2022, true);
  const found: string[] = [];
  file.forEachChild((node) => {
    if (!ts.isInterfaceDeclaration(node) || node.name.text !== name) return;
    for (const m of node.members) {
      if (!ts.isPropertySignature(m)) continue;
      const readonly = m.modifiers?.some((x) => x.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false;
      found.push(
        `${readonly ? 'readonly ' : ''}${m.name.getText(file)}${m.questionToken ? '?' : ''}: ${m.type?.getText(file) ?? ''}`,
      );
    }
  });
  return found;
}

describe('checkApiNames', () => {
  it('accepts the fixture tables and the empty tables', () => {
    expect(() => checkApiNames(model, FIXTURE_API_NAMES)).not.toThrow();
    expect(() => checkApiNames(model, EMPTY_API_NAMES)).not.toThrow();
  });

  it('refuses an override on an unknown struct or member', () => {
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Ghost: { Text: 'Txt' } } })),
    ).toThrow('api-names.json: memberOverrides names unknown struct "Ghost"');
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Label: { Txt: 'Text' } } })),
    ).toThrow('api-names.json: "Label.Txt" is not a member of Label');
  });

  it('refuses an override that equals the CloudFormation name or is not PascalCase', () => {
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Label: { Text: 'Text' } } })),
    ).toThrow('api-names.json: "Label.Text" override equals the CloudFormation name; remove it');
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Label: { Text: 'txt' } } })),
    ).toThrow('api-names.json: "Label.Text" API spelling "txt" is not PascalCase');
  });

  it('refuses a reshape on an unknown resource, with no members, or naming a member the resource lacks', () => {
    expect(() =>
      checkApiNames(
        model,
        api({ reshapes: { Gadget: { nestUnder: 'Gadget', members: ['Definition'] } } }),
      ),
    ).toThrow('api-names.json: reshapes names unknown resource "Gadget"; expected one of Widget');
    expect(() =>
      checkApiNames(model, api({ reshapes: { Widget: { nestUnder: 'Widget', members: [] } } })),
    ).toThrow('api-names.json: reshape "Widget": members is empty');
    expect(() =>
      checkApiNames(
        model,
        api({ reshapes: { Widget: { nestUnder: 'Widget', members: ['Nope'] } } }),
      ),
    ).toThrow('api-names.json: reshape "Widget": "Nope" is not a member of WidgetResource');
  });

  it('refuses a nestUnder that is the API key of a top-level member, and members that are not sorted and unique', () => {
    // One test, against the effective keys: Shape stays at the top level here.
    expect(() =>
      checkApiNames(
        model,
        api({ reshapes: { Widget: { nestUnder: 'Shape', members: ['Definition'] } } }),
      ),
    ).toThrow(
      'api-names.json: reshape "Widget": nestUnder "Shape" is also the API spelling of WidgetResource.Shape',
    );
    expect(() =>
      checkApiNames(
        model,
        api({ reshapes: { Widget: { nestUnder: 'Widget', members: ['Shape', 'Definition'] } } }),
      ),
    ).toThrow('api-names.json: reshape "Widget": members must be sorted and unique');
    expect(() =>
      checkApiNames(
        model,
        api({
          reshapes: { Widget: { nestUnder: 'Widget', members: ['Definition', 'Definition'] } },
        }),
      ),
    ).toThrow('api-names.json: reshape "Widget": members must be sorted and unique');
  });

  it('refuses an API spelling that is another member of the struct', () => {
    // cli-input.json would carry two identical keys.
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Label: { Text: 'Size' } } })),
    ).toThrow('api-names.json: "Label.Text" API spelling "Size" is also a member of Label');
  });

  it('refuses two overrides in one struct that map to one API name', () => {
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Label: { Size: 'Txt', Text: 'Txt' } } })),
    ).toThrow('api-names.json: "Label.Text" and "Label.Size" both map to API name "Txt"');
  });

  it('accepts a swap of two members: the effective keys are still distinct', () => {
    // Label has Size and Text. Compared against the CloudFormation names the swap looked like two
    // clashes; the effective API keys are Text and Size, once each.
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Label: { Size: 'Text', Text: 'Size' } } })),
    ).not.toThrow();
    // A rename onto a name that another member vacates is fine too.
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { Label: { Size: 'Kind', Text: 'Size' } } })),
    ).not.toThrow();
  });

  it('refuses an override spelling that equals the reshape nestUnder of its resource struct', () => {
    // WidgetResource.WidgetId would be sent as "Widget", the key the reshape nests Definition and
    // Shape under: cli-input.json would carry two "Widget" keys.
    expect(() =>
      checkApiNames(model, api({ memberOverrides: { WidgetResource: { WidgetId: 'Widget' } } })),
    ).toThrow(
      'api-names.json: reshape "Widget": nestUnder "Widget" is also the API spelling of WidgetResource.WidgetId',
    );
  });

  it('allows an override spelling of a member that moves under nestUnder to equal a top-level key', () => {
    // Definition moves under "Widget", so its API key lives one level down and cannot clash with
    // the top-level WidgetId.
    expect(() =>
      checkApiNames(
        model,
        api({ memberOverrides: { WidgetResource: { Definition: 'WidgetId' } } }),
      ),
    ).not.toThrow();
  });

  it('allows a nestUnder equal to the CloudFormation name of a member that an override renames', () => {
    // WidgetId is sent as "Id", so the key "WidgetId" is free for the nested level. Compared with the
    // CloudFormation names this looked like a clash.
    expect(() =>
      checkApiNames(
        model,
        api({
          memberOverrides: { WidgetResource: { WidgetId: 'Id' } },
          reshapes: { Widget: { nestUnder: 'WidgetId', members: ['Definition', 'Shape'] } },
        }),
      ),
    ).not.toThrow();
  });

  it('allows a nestUnder equal to the CloudFormation name of a member that the reshape moves', () => {
    // Definition moves down one level, so the top-level key "Definition" belongs to the wrapper.
    expect(() =>
      checkApiNames(
        model,
        api({
          reshapes: { Widget: { nestUnder: 'Definition', members: ['Definition', 'Shape'] } },
        }),
      ),
    ).not.toThrow();
  });

  it('refuses an empty override table for a struct', () => {
    expect(() => checkApiNames(model, api({ memberOverrides: { Label: {} } }))).toThrow(
      'api-names.json: memberOverrides "Label" is empty; remove it',
    );
  });
});

// checkApiNames admits tables that only one transform gets right: a single pass over the properties
// into a fresh object. These cases run the accepted tables through the reference transform.
describe('applyApiShape', () => {
  const shaped = (patch: Partial<ApiNames>, struct: string, props: Record<string, unknown>) => {
    const tables = api(patch);
    checkApiNames(model, tables);
    return applyApiShape(props, struct, tables, model);
  };

  // The planted alternative: rename in place, then nest by CloudFormation name.
  const renameThenNest = (
    props: Record<string, unknown>,
    overrides: Record<string, string>,
    nestUnder: string,
    members: string[],
  ): Record<string, unknown> => {
    const top: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) top[overrides[k] ?? k] = v;
    const nested: Record<string, unknown> = {};
    for (const m of members) {
      nested[overrides[m] ?? m] = top[m];
      delete top[m];
    }
    top[nestUnder] = nested;
    return top;
  };

  it('returns a fresh object and leaves its input alone', () => {
    const props = { Text: 'a', Size: 'b' };
    const out = applyApiShape(props, 'Label', api({}), model);
    expect(out).toEqual({ Txt: 'a', Size: 'b' });
    expect(out).not.toBe(props);
    expect(props).toEqual({ Text: 'a', Size: 'b' });
  });

  it('swaps two members in one pass', () => {
    const out = shaped({ memberOverrides: { Label: { Size: 'Text', Text: 'Size' } } }, 'Label', {
      Size: 'S',
      Text: 'T',
    });
    expect(out).toEqual({ Text: 'S', Size: 'T' });
  });

  it('keys a moved member by its override even when that spelling is a top-level key', () => {
    const props = { WidgetId: 'w', Definition: { x: 1 }, Shape: { y: 2 } };
    const patch = { memberOverrides: { WidgetResource: { Definition: 'WidgetId' } } };
    const expected = { WidgetId: 'w', Widget: { WidgetId: { x: 1 }, Shape: { y: 2 } } };
    expect(shaped(patch, 'WidgetResource', props)).toEqual(expected);
    // Renaming first collides with the top-level WidgetId; the alternative gets this case wrong.
    expect(
      renameThenNest(props, { Definition: 'WidgetId' }, 'Widget', ['Definition', 'Shape']),
    ).not.toEqual(expected);
  });

  it('nests under a name that is the CloudFormation name of a member an override renames', () => {
    const props = { WidgetId: 'w', Definition: 1, Shape: 2 };
    const patch = {
      memberOverrides: { WidgetResource: { WidgetId: 'Id' } },
      reshapes: { Widget: { nestUnder: 'WidgetId', members: ['Definition', 'Shape'] } },
    };
    expect(shaped(patch, 'WidgetResource', props)).toEqual({
      Id: 'w',
      WidgetId: { Definition: 1, Shape: 2 },
    });
  });

  it('nests under the CloudFormation name of a member the reshape moves', () => {
    const props = { WidgetId: 'w', Definition: 1, Shape: 2 };
    const patch = {
      reshapes: { Widget: { nestUnder: 'Definition', members: ['Definition', 'Shape'] } },
    };
    expect(shaped(patch, 'WidgetResource', props)).toEqual({
      WidgetId: 'w',
      Definition: { Definition: 1, Shape: 2 },
    });
  });

  it('adds no nested object when no moved member is present', () => {
    expect(shaped({}, 'WidgetResource', { WidgetId: 'w' })).toEqual({ WidgetId: 'w' });
  });

  it('walks nested structs and map values from the root, inside a member the reshape moves too', () => {
    // WidgetResource.Definition is a WidgetDefinition whose Label is a Label and whose Tags map holds Labels; WidgetResource.Labels
    // is a map of Labels. One call at the root renames Label.Text at every depth.
    const props = {
      WidgetId: 'w',
      Definition: { Name: 'n', Label: { Text: 'a' }, Tags: { x: { Text: 'b' } } },
      Labels: { k: { Text: 'c' } },
    };
    expect(shaped({}, 'WidgetResource', props)).toEqual({
      WidgetId: 'w',
      Labels: { k: { Txt: 'c' } },
      Widget: { Definition: { Name: 'n', Label: { Txt: 'a' }, Tags: { x: { Txt: 'b' } } } },
    });
    expect(props.Definition.Label).toEqual({ Text: 'a' });
  });

  it('walks arrays of structs, maps of arrays and arrays of arrays, and leaves a value of the wrong kind alone', () => {
    const synthetic = {
      structs: [
        {
          name: 'Outer',
          members: [
            { cfnName: 'Rows', type: { kind: 'array', items: { kind: 'struct', name: 'Inner' } } },
            {
              cfnName: 'Grid',
              type: {
                kind: 'map',
                values: { kind: 'array', items: { kind: 'struct', name: 'Inner' } },
              },
            },
            { cfnName: 'One', type: { kind: 'struct', name: 'Inner' } },
          ],
        },
        { name: 'Inner', members: [{ cfnName: 'Text', type: { kind: 'string' } }] },
      ],
      resources: [],
    } as unknown as Model;
    const tables = api({ memberOverrides: { Inner: { Text: 'Txt' } }, reshapes: {} });
    expect(
      applyApiShape(
        {
          Rows: [{ Text: 'a' }, { Text: 'b' }],
          Grid: { g: [{ Text: 'c' }] },
          One: 'not an object',
        },
        'Outer',
        tables,
        synthetic,
      ),
    ).toEqual({
      Rows: [{ Txt: 'a' }, { Txt: 'b' }],
      Grid: { g: [{ Txt: 'c' }] },
      One: 'not an object',
    });
  });

  it('applies a reshape at the resource struct that names it and nowhere else, and refuses an unknown struct', () => {
    // A nested struct that merely shares the nestUnder spelling is not reshaped: only <Short>Resource takes the table.
    const nested = shaped({}, 'WidgetResource', { Definition: { Label: { Text: 'a' } } });
    expect(nested).toEqual({ Widget: { Definition: { Label: { Txt: 'a' } } } });
    expect(() => applyApiShape({}, 'Ghost', api({}), model)).toThrow(
      'applyApiShape: unknown struct "Ghost"',
    );
  });
});

// The two transforms and the emitted names.ts, run over one model: the reference transform over the model, the tables-only transform
// over tables built in memory, and the tables-only transform over the exports of the names.ts the emitter writes for that model.
describe('the transforms over one model with array and map wraps', () => {
  // The fixture, plus an array of structs and a string member spelled like a member the reshape moves, both inside WidgetDefinition.
  const wrapped = buildModel(
    loadFixture((s) => {
      const def = s.definitions!['WidgetDefinition']!;
      def.properties!['Shape'] = { type: 'string' };
      def.properties!['Notes'] = { type: 'array', items: { $ref: '#/definitions/Label' } };
      return s;
    }),
  );
  const input = {
    WidgetId: 'w',
    Definition: {
      Name: 'n',
      Shape: 'round',
      Label: { Text: 'a' },
      Notes: [{ Text: 'b' }, { Text: 'c' }],
      Tags: { x: { Text: 'd' } },
    },
    Shape: { CircleShape: { Radius: 1 } },
    Labels: { k: { Text: 'e' } },
  };
  const expected = {
    WidgetId: 'w',
    Labels: { k: { Txt: 'e' } },
    Widget: {
      Definition: {
        Name: 'n',
        Shape: 'round',
        Label: { Txt: 'a' },
        Notes: [{ Txt: 'b' }, { Txt: 'c' }],
        Tags: { x: { Txt: 'd' } },
      },
      Shape: { CircleShape: { Radius: 1 } },
    },
  };
  const inMemory: ApiShapeTables = {
    overridesCfn: FIXTURE_API_NAMES.memberOverrides,
    reshapes: FIXTURE_API_NAMES.reshapes,
    walk: buildApiShapeWalk(wrapped, FIXTURE_API_NAMES),
    roots: buildApiResourceRoots(wrapped),
  };
  const emittedText = emitNames(wrapped, FIXTURE_API_NAMES);

  it('puts the wraps in the walk: an array layer, and a map layer', () => {
    expect(inMemory.walk['WidgetDefinition']).toEqual({
      Label: { struct: 'Label' },
      Notes: { struct: 'Label', wrap: ['array'] },
      Tags: { struct: 'Label', wrap: ['map'] },
    });
  });

  it('keeps a member of a walked nested struct in place when its name is a moved member of the resource', () => {
    // WidgetResource moves Definition and Shape under Widget; WidgetDefinition has its own string member Shape, which stays.
    const before = JSON.stringify(input);
    expect(applyApiShape(input, 'WidgetResource', FIXTURE_API_NAMES, wrapped)).toEqual(expected);
    expect(applyApiShapeFromTables(input, 'Widget', inMemory)).toEqual(expected);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('gives the same output from the exports of the emitted names.ts', () => {
    expect(applyApiShapeFromTables(input, 'Widget', tablesOfEmitted(emittedText))).toEqual(
      expected,
    );
  });

  it('is not met by an emitter that drops the wraps (control for the emitted-tables case)', () => {
    const mutant = emittedText.replace(/, wrap: \[[^\]]*\]/g, '');
    expect(mutant).not.toBe(emittedText);
    expect(applyApiShapeFromTables(input, 'Widget', tablesOfEmitted(mutant))).not.toEqual(expected);
  });

  it('emits ApiShapeEdge with the members of the source type', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'api-names.ts'), 'utf8');
    const fromSource = interfaceShape(source, 'ApiShapeEdge');
    expect(fromSource).toEqual([
      'readonly struct: string',
      "readonly wrap?: readonly ('array' | 'map')[]",
    ]);
    expect(interfaceShape(emittedText, 'ApiShapeEdge')).toEqual(fromSource);
    // And the comparison can fail: an emitted edge that lost its optional wrap differs.
    const drifted = emittedText.replace('readonly wrap?:', 'readonly wrap:');
    expect(interfaceShape(drifted, 'ApiShapeEdge')).not.toEqual(fromSource);
  });

  it('emits API_RESOURCE_ROOTS: every resource short name to its root struct, sorted', () => {
    expect(tablesOfEmitted(emittedText).roots).toEqual({ Widget: 'WidgetResource' });
    expect(inMemory.roots).toEqual({ Widget: 'WidgetResource' });
  });
});

describe('the tables-only transform takes the resource short name', () => {
  const tables: ApiShapeTables = {
    overridesCfn: FIXTURE_API_NAMES.memberOverrides,
    reshapes: FIXTURE_API_NAMES.reshapes,
    walk: buildApiShapeWalk(model, FIXTURE_API_NAMES),
    roots: buildApiResourceRoots(model),
  };
  const props = { WidgetId: 'w', Definition: 1, Shape: 2 };

  it('nests under the short name, and refuses the root struct name instead of returning the members flat', () => {
    expect(applyApiShapeFromTables(props, 'Widget', tables)).toEqual({
      WidgetId: 'w',
      Widget: { Definition: 1, Shape: 2 },
    });
    expect(() => applyApiShapeFromTables(props, 'WidgetResource', tables)).toThrow(
      'unknown resource "WidgetResource"; expected one of Widget',
    );
  });

  it('refuses an unknown name, a struct that is not a root, and a name the table only inherits', () => {
    expect(() => applyApiShapeFromTables(props, 'Ghost', tables)).toThrow(
      'unknown resource "Ghost"; expected one of Widget',
    );
    expect(() => applyApiShapeFromTables(props, 'Label', tables)).toThrow(
      'unknown resource "Label"',
    );
    expect(() => applyApiShapeFromTables(props, 'toString', tables)).toThrow(
      'unknown resource "toString"',
    );
  });
});

describe('an output key written twice is refused, by both transforms', () => {
  const tables: ApiShapeTables = {
    overridesCfn: FIXTURE_API_NAMES.memberOverrides,
    reshapes: FIXTURE_API_NAMES.reshapes,
    walk: buildApiShapeWalk(model, FIXTURE_API_NAMES),
    roots: buildApiResourceRoots(model),
  };
  const both = (input: Record<string, unknown>, ...named: string[]): void => {
    for (const run of [
      () => applyApiShape(input, 'WidgetResource', FIXTURE_API_NAMES, model),
      () => applyApiShapeFromTables(input, 'Widget', tables),
    ]) {
      expect(run).toThrow(new RegExp(named.map((n) => `(?=.*${n})`).join(''), 's'));
    }
  };

  it('refuses an undeclared key that equals the API spelling of a renamed member', () => {
    // Label.Text is sent as Txt; an undeclared Txt beside it would overwrite or be overwritten by key order.
    both({ Labels: { k: { Text: 'a', Txt: 'b' } } }, 'Label', 'Txt');
    both({ Labels: { k: { Txt: 'b', Text: 'a' } } }, 'Label', 'Txt');
  });

  it('refuses an undeclared key that equals nestUnder beside the moved members', () => {
    both({ WidgetId: 'w', Definition: 1, Widget: 'x' }, 'WidgetResource', 'Widget');
    both({ Widget: 'x', WidgetId: 'w', Definition: 1 }, 'WidgetResource', 'Widget');
  });

  it('does not refuse an undeclared key beside a reshape with nothing to move', () => {
    expect(applyApiShape({ Widget: 'x' }, 'WidgetResource', FIXTURE_API_NAMES, model)).toEqual({
      Widget: 'x',
    });
    expect(applyApiShapeFromTables({ Widget: 'x' }, 'Widget', tables)).toEqual({ Widget: 'x' });
  });
});

// names.ts carries API_RESOURCE_ROOTS (so a request writer needs no metadata) and metadata.ts carries RESOURCE_METADATA[short].structName.
// Both emitters read each resource's structName, so the two files name one struct per resource by construction.
describe('API_RESOURCE_ROOTS and RESOURCE_METADATA structName agree', () => {
  it('loads both emitted texts and finds the same struct for every resource', () => {
    const files = emitAll(model, FIXTURE_API_NAMES);
    const roots = tablesOfEmitted(files['names.ts']).roots;
    const loaded = loadGenerated({ 'metadata.ts': files['metadata.ts'] }, 'metadata.ts');
    fs.rmSync(loaded.dir, { recursive: true, force: true });
    const metadata = loaded.mod['RESOURCE_METADATA'] as unknown as Record<
      string,
      { structName: string }
    >;
    expect(Object.keys(roots)).toEqual(['Widget']);
    expect(Object.keys(metadata).sort()).toEqual(Object.keys(roots).sort());
    for (const short of Object.keys(roots)) {
      expect(metadata[short]!.structName).toBe(roots[short]);
    }
  });

  // Both emitters read each resource's `structName`, so the two files agree for any model, whatever name the root struct carries.
  it('writes the struct name each resource carries into both files', () => {
    const renamed: Model = {
      ...model,
      resources: model.resources.map((r) => ({ ...r, structName: 'WidgetDefinition' })),
    };
    const files = emitAll(renamed, EMPTY_API_NAMES);
    expect(tablesOfEmitted(files['names.ts']).roots).toEqual({ Widget: 'WidgetDefinition' });
    expect(files['metadata.ts']).toContain(`structName: 'WidgetDefinition'`);
  });

  // The one guard left is for a hand-built model: a root struct the model does not have is refused by resource, in both emitters.
  it('refuses, by resource, a root struct the model does not have', () => {
    const broken: Model = {
      ...model,
      resources: model.resources.map((r) => ({ ...r, structName: 'WidgetRoot' })),
    };
    const message = 'resource "Widget": root struct "WidgetRoot" is not a struct of the model';
    expect(() => emitMetadata(broken)).toThrow(message);
    expect(() => emitNames(broken, FIXTURE_API_NAMES)).toThrow(message);
  });
});

// names.ts exports API_SHAPE_WALK so a request writer that cannot import the generator can walk to every renamed or nested member:
// the member-type graph, minimal, for the structs that reach an override or a reshape.
describe('buildApiShapeWalk', () => {
  it('lists, sorted, only the struct-typed members that lead to an override or a reshape, marking maps and arrays', () => {
    expect(buildApiShapeWalk(model, FIXTURE_API_NAMES)).toEqual({
      WidgetDefinition: {
        Label: { struct: 'Label' },
        Tags: { struct: 'Label', wrap: ['map'] },
      },
      WidgetResource: {
        Definition: { struct: 'WidgetDefinition' },
        Labels: { struct: 'Label', wrap: ['map'] },
      },
    });
    // Sorted by struct and by member, so the emitted table is deterministic.
    const walk = buildApiShapeWalk(model, FIXTURE_API_NAMES);
    expect(Object.keys(walk)).toEqual([...Object.keys(walk)].sort());
  });

  it('is empty when no table names anything, and lists a reshape-only resource root with no children as nothing', () => {
    expect(buildApiShapeWalk(model, EMPTY_API_NAMES)).toEqual({});
    expect(
      buildApiShapeWalk(model, { memberOverrides: {}, reshapes: FIXTURE_API_NAMES.reshapes }),
    ).toEqual({});
  });

  it('follows a chain through arrays and maps, and stops on a cycle', () => {
    const synthetic = {
      structs: [
        {
          name: 'Root',
          members: [
            { cfnName: 'Rows', type: { kind: 'array', items: { kind: 'struct', name: 'Row' } } },
            { cfnName: 'Other', type: { kind: 'struct', name: 'Plain' } },
          ],
        },
        {
          name: 'Row',
          members: [
            { cfnName: 'Cell', type: { kind: 'struct', name: 'Cell' } },
            { cfnName: 'Self', type: { kind: 'struct', name: 'Row' } },
          ],
        },
        {
          name: 'Cell',
          members: [
            {
              cfnName: 'Marks',
              type: {
                kind: 'map',
                values: { kind: 'array', items: { kind: 'struct', name: 'Mark' } },
              },
            },
          ],
        },
        { name: 'Mark', members: [{ cfnName: 'Text', type: { kind: 'string' } }] },
        { name: 'Plain', members: [{ cfnName: 'Text', type: { kind: 'string' } }] },
      ],
      resources: [{ short: 'Root', structName: 'Root' }],
    } as unknown as Model;
    const tables = api({ memberOverrides: { Mark: { Text: 'Txt' } }, reshapes: {} });
    expect(buildApiShapeWalk(synthetic, tables)).toEqual({
      Cell: { Marks: { struct: 'Mark', wrap: ['map', 'array'] } },
      Root: { Rows: { struct: 'Row', wrap: ['array'] } },
      Row: { Cell: { struct: 'Cell' }, Self: { struct: 'Row' } },
    });
  });

  // Every struct an override or a reshape names has to be reachable through the walk from a resource root, or the writer would never
  // get to it. `unreachable` is the check; the planted walk with a missing edge is the red control.
  const unreachable = (
    walk: ReturnType<typeof buildApiShapeWalk>,
    roots: readonly string[],
    targets: readonly string[],
  ): string[] => {
    const seen = new Set(roots);
    for (const r of seen) {
      for (const edge of Object.values(walk[r] ?? {})) seen.add(edge.struct);
    }
    return targets.filter((t) => !seen.has(t));
  };
  const targetsOf = (m: Model, tables: ApiNames): string[] => [
    ...Object.keys(tables.memberOverrides),
    ...Object.keys(tables.reshapes).map((s) => m.resources.find((r) => r.short === s)!.structName),
  ];

  it('reaches every struct the committed override and reshape tables name, from the resource roots', () => {
    const root = path.join(__dirname, '..');
    const real = buildModel(
      loadSchemas(
        path.join(root, 'schemas'),
        path.join(root, 'overrides.json'),
        path.join(root, 'variants.json'),
      ),
    );
    const realApi = loadApiNames(path.join(root, 'api-names.json'));
    const roots = real.resources.map((r) => r.structName);
    expect(unreachable(buildApiShapeWalk(real, realApi), roots, targetsOf(real, realApi))).toEqual(
      [],
    );
    const fixtureRoots = model.resources.map((r) => r.structName);
    expect(
      unreachable(
        buildApiShapeWalk(model, FIXTURE_API_NAMES),
        fixtureRoots,
        targetsOf(model, FIXTURE_API_NAMES),
      ),
    ).toEqual([]);
  });

  it('finds a planted entry that has no path from any root', () => {
    const walk = buildApiShapeWalk(model, FIXTURE_API_NAMES);
    const roots = model.resources.map((r) => r.structName);
    // The planted override names a struct no root leads to (Item is a struct of the fixture that nothing reaches a rename through).
    expect(unreachable(walk, roots, ['Label', 'Item'])).toEqual(['Item']);
    // And a walk with the edge into Label removed loses Label too.
    const cut = {
      ...walk,
      WidgetDefinition: {},
      WidgetResource: { Definition: { struct: 'WidgetDefinition' } },
    };
    expect(unreachable(cut, roots, ['Label'])).toEqual(['Label']);
  });
});

// names.ts also exports JSON_DOCUMENT_MEMBERS and JSON_DOCUMENT_WALK, so a request writer that respells the keys of a request can
// leave a JSON document as it was given: the members that are documents, and the member-type graph that leads to them. The walk is
// API_SHAPE_WALK's closure with the structs that hold a document as its seeds.
describe('buildJsonDocumentTables', () => {
  /**
   * Root holds a document and reaches Mark, which holds one, through an array of Row (Row refers to itself) and Cell's map of arrays;
   * Plain is off every path; Island holds two documents, written out of order, and nothing leads to it. Structs and members are
   * listed out of order, so a table that came out sorted was sorted by the builder.
   */
  const synthetic = {
    structs: [
      {
        name: 'Root',
        members: [
          { cfnName: 'Spec', type: { kind: 'json' } },
          { cfnName: 'Rows', type: { kind: 'array', items: { kind: 'struct', name: 'Row' } } },
          { cfnName: 'Other', type: { kind: 'struct', name: 'Plain' } },
        ],
      },
      {
        name: 'Row',
        members: [
          { cfnName: 'Self', type: { kind: 'struct', name: 'Row' } },
          { cfnName: 'Cell', type: { kind: 'struct', name: 'Cell' } },
        ],
      },
      {
        name: 'Cell',
        members: [
          {
            cfnName: 'Marks',
            type: {
              kind: 'map',
              values: { kind: 'array', items: { kind: 'struct', name: 'Mark' } },
            },
          },
        ],
      },
      {
        name: 'Mark',
        members: [
          { cfnName: 'Text', type: { kind: 'string' } },
          { cfnName: 'Body', type: { kind: 'json' } },
        ],
      },
      { name: 'Plain', members: [{ cfnName: 'Text', type: { kind: 'string' } }] },
      {
        name: 'Island',
        members: [
          { cfnName: 'Zeta', type: { kind: 'json' } },
          { cfnName: 'Alpha', type: { kind: 'json' } },
          { cfnName: 'Name', type: { kind: 'string' } },
        ],
      },
    ],
    resources: [{ short: 'Root', structName: 'Root' }],
  } as unknown as Model;

  it('lists, sorted, the members that are documents and only the struct-typed members that lead on to one, marking maps and arrays', () => {
    expect(buildJsonDocumentTables(synthetic)).toEqual({
      members: { Island: ['Alpha', 'Zeta'], Mark: ['Body'], Root: ['Spec'] },
      walk: {
        Cell: { Marks: { struct: 'Mark', wrap: ['map', 'array'] } },
        Root: { Rows: { struct: 'Row', wrap: ['array'] } },
        Row: { Cell: { struct: 'Cell' }, Self: { struct: 'Row' } },
      },
    });
  });

  it('is sorted by struct and by member, so the emitted tables are deterministic', () => {
    const { members, walk } = buildJsonDocumentTables(synthetic);
    expect(Object.keys(members)).toEqual(['Island', 'Mark', 'Root']);
    expect(members['Island']).toEqual(['Alpha', 'Zeta']);
    expect(Object.keys(walk)).toEqual(['Cell', 'Root', 'Row']);
    expect(Object.keys(walk['Row']!)).toEqual(['Cell', 'Self']);
  });

  it('is empty for a model with no JSON-document member, though the same model has members that rename or nest', () => {
    expect(buildJsonDocumentTables(model)).toEqual({ members: {}, walk: {} });
    // The API-shape walk of the same model is a different closure and is not empty.
    expect(Object.keys(buildApiShapeWalk(model, FIXTURE_API_NAMES))).not.toEqual([]);
  });

  it('leaves out a struct that holds a document and leads on to none, and a member into a struct off every path', () => {
    const { walk } = buildJsonDocumentTables(synthetic);
    expect(Object.keys(walk)).not.toContain('Island');
    expect(Object.keys(walk)).not.toContain('Mark');
    expect(walk['Root']).not.toHaveProperty('Other');
  });

  it('ends at a cycle that never reaches a document, and keeps a cycle that does', () => {
    const cyclic = {
      structs: [
        { name: 'A', members: [{ cfnName: 'B', type: { kind: 'struct', name: 'B' } }] },
        { name: 'B', members: [{ cfnName: 'A', type: { kind: 'struct', name: 'A' } }] },
        {
          name: 'C',
          members: [
            { cfnName: 'D', type: { kind: 'struct', name: 'D' } },
            { cfnName: 'Doc', type: { kind: 'json' } },
          ],
        },
        { name: 'D', members: [{ cfnName: 'C', type: { kind: 'struct', name: 'C' } }] },
      ],
      resources: [],
    } as unknown as Model;
    expect(buildJsonDocumentTables(cyclic)).toEqual({
      members: { C: ['Doc'] },
      walk: { C: { D: { struct: 'D' } }, D: { C: { struct: 'C' } } },
    });
  });

  // A document below an array or map layer is in neither table (the members table lists direct `json` members, and a walk edge
  // leads to a struct), so a request writer would respell its keys with no error. The builder and the jsii checks refuse the
  // shape and validate.ts refuses it too; this table builder refuses it the same way.
  it.each([
    ['an array', { kind: 'array', items: { kind: 'json' } }],
    ['a map', { kind: 'map', values: { kind: 'json' } }],
    ['an array of maps', { kind: 'array', items: { kind: 'map', values: { kind: 'json' } } }],
    ['a map of arrays', { kind: 'map', values: { kind: 'array', items: { kind: 'json' } } }],
  ])(
    'refuses a JSON document held in %s, however deep, instead of leaving it out of both tables',
    (_layers, type) => {
      // Alone, the struct holds no document member of its own and nothing leads to it: it is in neither table.
      const alone = {
        structs: [{ name: 'Holder', members: [{ cfnName: 'Docs', type }] }],
        resources: [],
      } as unknown as Model;
      expect(() => buildJsonDocumentTables(alone)).toThrow(
        'Holder.Docs: a JSON document is a member type only',
      );
      // Beside a direct document member, and after a struct that is fine, it is refused all the same.
      const beside = {
        structs: [
          { name: 'Fine', members: [{ cfnName: 'Doc', type: { kind: 'json' } }] },
          {
            name: 'Holder',
            members: [
              { cfnName: 'Doc', type: { kind: 'json' } },
              { cfnName: 'Docs', type },
            ],
          },
        ],
        resources: [],
      } as unknown as Model;
      expect(() => buildJsonDocumentTables(beside)).toThrow(
        'Holder.Docs: a JSON document is a member type only',
      );
    },
  );

  it('names the first struct in name order that holds a document below a layer, and the member by its CloudFormation name', () => {
    const two = {
      structs: [
        {
          name: 'Zed',
          members: [{ cfnName: 'Late', type: { kind: 'array', items: { kind: 'json' } } }],
        },
        {
          name: 'Alpha',
          members: [{ cfnName: 'Early', type: { kind: 'map', values: { kind: 'json' } } }],
        },
      ],
      resources: [],
    } as unknown as Model;
    expect(() => buildJsonDocumentTables(two)).toThrow(
      /^Alpha\.Early: a JSON document is a member type only$/,
    );
  });

  it('accepts every other layered member, so the refusal is for a document and nothing else', () => {
    const layered = {
      structs: [
        {
          name: 'Layers',
          members: [
            { cfnName: 'Texts', type: { kind: 'array', items: { kind: 'string' } } },
            { cfnName: 'Flags', type: { kind: 'map', values: { kind: 'boolean' } } },
            { cfnName: 'Kinds', type: { kind: 'array', items: { kind: 'enum', name: 'Kind' } } },
            {
              cfnName: 'Grid',
              type: {
                kind: 'array',
                items: { kind: 'array', items: { kind: 'number', integer: true } },
              },
            },
            { cfnName: 'Doc', type: { kind: 'json' } },
          ],
        },
      ],
      resources: [],
    } as unknown as Model;
    expect(buildJsonDocumentTables(layered)).toEqual({ members: { Layers: ['Doc'] }, walk: {} });
  });

  it('names, for the committed model, the two documents and the two edges that lead to one', () => {
    const root = path.join(__dirname, '..');
    const real = buildModel(
      loadSchemas(
        path.join(root, 'schemas'),
        path.join(root, 'overrides.json'),
        path.join(root, 'variants.json'),
      ),
    );
    expect(buildJsonDocumentTables(real)).toEqual({
      members: { FlowResource: ['FlowDefinition'], KbTemplateConfiguration: ['Template'] },
      walk: {
        KnowledgeBaseConfiguration: {
          TemplateConfiguration: { struct: 'KbTemplateConfiguration' },
        },
        KnowledgeBaseResource: {
          KnowledgeBaseConfiguration: { struct: 'KnowledgeBaseConfiguration' },
        },
      },
    });
  });
});

// The expected outputs of the reference transform over the COMMITTED tables and model, written by
// hand in tests/fixtures/api-shape-parity.json. The request writer in @cfq/core reimplements the
// transform from names.ts and must return exactly these outputs; this test is what keeps the
// fixture and the reference transform equal.
describe('applyApiShape against the parity fixture', () => {
  /** `struct` is the struct the reference transform starts at; `resource` is the short name the tables-only transform starts at. A case with only one of them runs through that transform alone. */
  interface ParityCase {
    readonly name: string;
    readonly struct?: string;
    readonly resource?: string;
    readonly input: Record<string, unknown>;
    readonly output: Record<string, unknown>;
  }
  /** A case the transforms must refuse; the message must name every string in `errorNames`. */
  interface RefusedCase {
    readonly name: string;
    readonly struct?: string;
    readonly resource?: string;
    /** Keys into `input`: the value at this path runs as a class instance, as a Date, or as a Set holding it (JSON cannot carry a prototype). */
    readonly instanceAt?: string[];
    readonly instanceOf?: 'Date' | 'Set';
    /** With `instanceAt`: the value at that path runs as a function, a symbol, a bigint, NaN, Infinity, undefined (an array entry), a hole (the array entry is deleted, so the array is sparse), or the object that holds it (a cycle). */
    readonly valueKind?:
      'function' | 'symbol' | 'bigint' | 'nan' | 'infinity' | 'undefined' | 'hole' | 'cycle';
    /** Usually an object; a null, a string or an array root is a case too. */
    readonly input: unknown;
    readonly errorNames: string[];
  }
  /** A case with its own tables, written the way names.ts exports them, for shapes the committed tables do not have. */
  interface WalkCase {
    readonly name: string;
    readonly resource: string;
    readonly input: Record<string, unknown>;
    readonly output: Record<string, unknown>;
    readonly tables: {
      readonly overridesCfn: Record<string, Record<string, string>>;
      readonly reshapes: Record<string, { nestUnder: string; members: string[] }>;
      readonly walk: ReturnType<typeof buildApiShapeWalk>;
      readonly roots: Record<string, string>;
    };
  }
  /** A case with its own small model and api-names tables, run through both transforms. */
  interface SyntheticCase {
    readonly name: string;
    readonly struct: string;
    readonly resource: string;
    readonly input: Record<string, unknown>;
    readonly output: Record<string, unknown>;
    readonly model: {
      readonly structs: { name: string; members: { cfnName: string; type: TypeRef }[] }[];
      readonly resources: { short: string; structName: string }[];
    };
    readonly api: ApiNames;
  }
  const root = path.join(__dirname, '..');
  const fixture = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures', 'api-shape-parity.json'), 'utf8'),
  ) as {
    cases: ParityCase[];
    refusedCases: RefusedCase[];
    walkCases: WalkCase[];
    syntheticCases: SyntheticCase[];
  };
  const syntheticModel = (c: SyntheticCase): Model => ({
    structs: c.model.structs.map((s) => ({
      name: s.name,
      origin: 'definition' as const,
      members: s.members.map((m) => ({
        cfnName: m.cfnName,
        name: m.cfnName,
        type: m.type,
        required: false,
      })),
      variant: false,
      constraintVariants: {},
    })),
    enums: [],
    memberNames: [],
    variants: [],
    resources: c.model.resources.map((r) => ({
      ...r,
      typeName: `AWS::Test::${r.short}`,
      primaryIdentifier: [],
      readOnlyProperties: [],
      createOnlyProperties: [],
      writeOnlyProperties: [],
      required: [],
    })),
  });
  const real = buildModel(
    loadSchemas(
      path.join(root, 'schemas'),
      path.join(root, 'overrides.json'),
      path.join(root, 'variants.json'),
    ),
  );
  const realApi = loadApiNames(path.join(root, 'api-names.json'));

  it('holds the cases the request writer must reproduce', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(6);
    expect(fixture.cases.some((c) => c.name.startsWith('nested:'))).toBe(true);
  });

  const withStruct = fixture.cases.filter((c) => c.struct !== undefined);
  const withResource = fixture.cases.filter((c) => c.resource !== undefined);

  /** The refused case's input: a copy with the value at `instanceAt` replaced by a class instance of the same members, by a Date, or by a Set holding the value. */
  class Held {}
  const inputOf = (c: RefusedCase): unknown => {
    if (c.instanceAt === undefined) return c.input;
    const copy = JSON.parse(JSON.stringify(c.input)) as Record<string, unknown>;
    let parent = copy;
    const keys = [...c.instanceAt];
    const last = keys.pop();
    if (last === undefined) throw new Error(`case "${c.name}": instanceAt names no key`);
    for (const key of keys) parent = parent[key] as Record<string, unknown>;
    if (c.valueKind === 'hole') {
      // JSON cannot express a hole: the entry is deleted, so the array keeps its length and forEach and map skip the index.
      delete parent[last];
      return copy;
    }
    if (c.valueKind !== undefined) {
      // A value JSON cannot carry: a function, a symbol, a bigint, NaN, Infinity, undefined, or a reference back to the object that holds it.
      const values: Record<Exclude<NonNullable<RefusedCase['valueKind']>, 'hole'>, unknown> = {
        function: () => 1,
        symbol: Symbol('held'),
        bigint: BigInt(1),
        nan: Number.NaN,
        infinity: Number.POSITIVE_INFINITY,
        undefined: undefined,
        cycle: parent,
      };
      parent[last] = values[c.valueKind];
      return copy;
    }
    const held =
      c.instanceOf === 'Date'
        ? new Date(0)
        : c.instanceOf === 'Set'
          ? new Set([parent[last]])
          : Object.assign(new Held(), parent[last] as Record<string, unknown>);
    expect(Object.getPrototypeOf(held)).not.toBe(Object.prototype);
    parent[last] = held;
    return copy;
  };

  it.each(withStruct.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const passed = c.input;
    const before = JSON.stringify(passed);
    expect(applyApiShape(passed, c.struct!, realApi, real)).toEqual(c.output);
    expect(JSON.stringify(passed)).toBe(before);
  });

  // The transform a writer builds from names.ts alone, run over the tables the emitter writes: names.ts is loaded as code and its
  // four exports are the only input, so a dropped wrap, a table emitted under another name or a skipped struct fails here.
  const emitted = tablesOfEmitted(emitNames(real, realApi));

  it('emits the same tables as the in-memory ones', () => {
    expect(emitted).toEqual({
      overridesCfn: realApi.memberOverrides,
      reshapes: realApi.reshapes,
      walk: buildApiShapeWalk(real, realApi),
      roots: buildApiResourceRoots(real),
    });
    expect(emitted.roots['Topic']).toBe('TopicResource');
    expect(Object.keys(emitted.roots)).toEqual(real.resources.map((r) => r.short).sort());
  });

  it.each(withResource.map((c) => [c.name, c] as const))(
    'from the exports of the emitted names.ts alone: %s',
    (_name, c) => {
      const passed = c.input;
      const before = JSON.stringify(passed);
      expect(applyApiShapeFromTables(passed, c.resource!, emitted)).toEqual(c.output);
      expect(JSON.stringify(passed)).toBe(before);
    },
  );

  it('holds cases for both transforms, and the refusals', () => {
    expect(withResource.length).toBeGreaterThanOrEqual(5);
    expect(fixture.refusedCases.length).toBeGreaterThanOrEqual(3);
    // The cases that start at a resource are the cases both transforms run.
    expect(withResource.some((c) => c.struct !== undefined)).toBe(true);
  });

  it.each(fixture.refusedCases.map((c) => [c.name, c] as const))('refuses: %s', (_name, c) => {
    const names = (message: string) => c.errorNames.filter((n) => !message.includes(n));
    const runs: (() => unknown)[] = [];
    const passed = inputOf(c) as Record<string, unknown>;
    if (c.struct !== undefined) runs.push(() => applyApiShape(passed, c.struct!, realApi, real));
    if (c.resource !== undefined) {
      runs.push(() => applyApiShapeFromTables(passed, c.resource!, emitted));
    }
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) {
      let message = '';
      try {
        run();
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).not.toBe('');
      expect(names(message)).toEqual([]);
    }
  });

  // One rule for every transform: a deep plain-object check over the whole input runs before the walk, so a value the walk would
  // never reach is refused like one it would.
  describe('the plain-object check over the whole input', () => {
    const refreshOnDayAt = (value: unknown): Record<string, unknown> => ({
      DataSetId: 'sales',
      Schedule: { ScheduleFrequency: { Interval: 'WEEKLY', RefreshOnDay: value, TimeZone: 'UTC' } },
    });
    const runs = (input: Record<string, unknown>): (() => unknown)[] => [
      () => applyApiShape(input, 'RefreshScheduleResource', realApi, real),
      () => applyApiShapeFromTables(input, 'RefreshSchedule', emitted),
    ];

    it('refuses a class whose members are getters on its prototype, at a struct no table walks', () => {
      class Getters {
        get DayOfWeek(): string {
          return 'MONDAY';
        }
      }
      for (const run of runs(refreshOnDayAt(new Getters()))) {
        expect(run).toThrow('$.Schedule.ScheduleFrequency.RefreshOnDay is an instance of Getters');
      }
    });

    it('refuses a Map inside an array no table walks, naming its index', () => {
      const input = {
        TopicId: 'sales',
        Name: 'Sales',
        DataSets: [{ DatasetName: 'a' }, new Map()],
      };
      expect(() => applyApiShape(input, 'TopicResource', realApi, real)).toThrow(
        '$.DataSets[1] is an instance of Map',
      );
      expect(() => applyApiShapeFromTables(input, 'Topic', emitted)).toThrow(
        '$.DataSets[1] is an instance of Map',
      );
    });

    it('refuses a Set at an array-wrapped edge of the tables, with its path', () => {
      const c = fixture.walkCases.find((x) => x.tables.walk.Sheet?.Rows?.wrap?.[0] === 'array')!;
      expect(() =>
        applyApiShapeFromTables({ Title: 't', Rows: new Set() }, c.resource, c.tables),
      ).toThrow('applyApiShapeFromTables: $.Rows is an instance of Set');
    });

    it('admits a wrongly kinded plain object or scalar at an array edge: it passes through, as designed', () => {
      const c = fixture.walkCases.find((x) => x.tables.walk.Sheet?.Rows?.wrap?.[0] === 'array')!;
      expect(applyApiShapeFromTables({ Title: 't', Rows: 'x' }, c.resource, c.tables)).toEqual({
        Title: 't',
        Rows: 'x',
      });
      expect(applyApiShapeFromTables({ Title: 't', Rows: { a: 1 } }, c.resource, c.tables)).toEqual(
        {
          Title: 't',
          Rows: { a: 1 },
        },
      );
    });

    it('admits a null-prototype object, an array and scalars below a struct no table walks', () => {
      const bare = Object.assign(Object.create(null) as Record<string, unknown>, {
        DayOfWeek: 'MONDAY',
        Days: [1, 'two', null, true],
      });
      for (const run of runs(refreshOnDayAt(bare))) {
        expect(run).not.toThrow();
      }
    });

    it('names an instance of an anonymous class as that, not as a "object" instance', () => {
      const anonymous = new (class {})();
      for (const run of runs(refreshOnDayAt(anonymous))) {
        expect(run).toThrow(
          '$.Schedule.ScheduleFrequency.RefreshOnDay is an instance of an anonymous class; only plain objects, arrays and scalars are shaped',
        );
      }
    });

    it('does not call an object whose members sit on a prototype object "a Object instance"', () => {
      const inherited = Object.create({ DayOfWeek: 'MONDAY' }) as object;
      for (const run of runs(refreshOnDayAt(inherited))) {
        expect(run).toThrow(
          '$.Schedule.ScheduleFrequency.RefreshOnDay is an object with a non-plain prototype; only plain objects, arrays and scalars are shaped',
        );
      }
    });

    it('does not trust an own data key named constructor: it is no class name', () => {
      class Held {}
      const odd = Object.assign(new Held(), { constructor: 'Pretender' });
      for (const run of runs(refreshOnDayAt(odd))) {
        expect(run).toThrow(
          '$.Schedule.ScheduleFrequency.RefreshOnDay is an object with a non-plain prototype',
        );
      }
    });

    it.each([
      ['a function', () => () => 1, 'a function'],
      ['a symbol', () => Symbol('s'), 'a symbol'],
      ['a bigint', () => BigInt(1), 'a bigint'],
    ])(
      'refuses %s with its path, where JSON.stringify would drop or choke on it',
      (_l, make, kind) => {
        for (const run of runs(refreshOnDayAt(make()))) {
          expect(run).toThrow(
            `$.Schedule.ScheduleFrequency.RefreshOnDay is ${kind}; only plain objects, arrays and scalars are shaped`,
          );
        }
      },
    );

    it('refuses a cycle with the path it closes at and the path it refers back to, not a RangeError', () => {
      const schedule: Record<string, unknown> = { ScheduleId: 'daily' };
      schedule.ScheduleFrequency = { Interval: 'WEEKLY', Back: schedule };
      for (const run of runs({ DataSetId: 'sales', Schedule: schedule })) {
        expect(run).toThrow('$.Schedule.ScheduleFrequency.Back refers back to $.Schedule');
      }
      const rows: unknown[] = [];
      rows.push(rows);
      expect(() =>
        applyApiShapeFromTables(
          { TopicId: 'sales', Name: 'Sales', DataSets: rows },
          'Topic',
          emitted,
        ),
      ).toThrow('$.DataSets[0] refers back to $.DataSets');
    });

    it('admits one object referenced from two places: a shared value is no cycle (pins kept behavior)', () => {
      const shared = { DayOfWeek: 'MONDAY' };
      const input = {
        DataSetId: 'sales',
        Schedule: {
          ScheduleFrequency: { Interval: 'WEEKLY', RefreshOnDay: shared, Extra: [shared] },
        },
      };
      for (const run of runs(input)) {
        expect(run).not.toThrow();
      }
    });
  });

  it.each(fixture.walkCases.map((c) => [c.name, c] as const))(
    'with its own tables: %s',
    (_name, c) => {
      expect(applyApiShapeFromTables(c.input, c.resource, c.tables)).toEqual(c.output);
    },
  );

  // A reshape belongs to the resource's root struct. A <Short>Resource struct that appears below another member is renamed by
  // its struct's overrides like any other struct and is never reshaped there, in the reference and in the tables-only transform.
  it.each(fixture.syntheticCases.map((c) => [c.name, c] as const))(
    'on a synthetic model, both transforms agree: %s',
    (_name, c) => {
      const synthetic = syntheticModel(c);
      expect(() => checkApiNames(synthetic, c.api)).not.toThrow();
      const tables: ApiShapeTables = {
        overridesCfn: c.api.memberOverrides,
        reshapes: c.api.reshapes,
        walk: buildApiShapeWalk(synthetic, c.api),
        roots: buildApiResourceRoots(synthetic),
      };
      expect(applyApiShape(c.input, c.struct, c.api, synthetic)).toEqual(c.output);
      expect(applyApiShapeFromTables(c.input, c.resource, tables)).toEqual(c.output);
    },
  );

  it('is not met by a transform that moves the reshaped names at every level (the same-name case discriminates)', () => {
    // The planted alternative: the move list applies in every walked struct, not only at the resource root.
    const everywhere = (
      value: unknown,
      edge: { struct: string; wrap?: readonly string[] },
      members: readonly string[],
      nestUnder: string,
      t: WalkCase['tables'],
    ): unknown => {
      if (Array.isArray(value)) return value.map((v) => everywhere(v, edge, members, nestUnder, t));
      if (typeof value !== 'object' || value === null) return value;
      const top: Record<string, unknown> = {};
      const nested: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        const next = t.walk[edge.struct]?.[k];
        const shaped = next === undefined ? v : everywhere(v, next, members, nestUnder, t);
        (members.includes(k) ? nested : top)[t.overridesCfn[edge.struct]?.[k] ?? k] = shaped;
      }
      if (Object.keys(nested).length > 0) top[nestUnder] = nested;
      return top;
    };
    const c = fixture.walkCases.find((x) => x.name.startsWith('a walked nested struct keeps'))!;
    const r = c.tables.reshapes['Board']!;
    expect(
      everywhere(c.input, { struct: 'BoardResource' }, r.members, r.nestUnder, c.tables),
    ).not.toEqual(c.output);
  });

  it('holds a case whose rename sits two levels below an array member', () => {
    expect(fixture.walkCases.some((c) => c.tables.walk.Sheet?.Rows?.wrap?.[0] === 'array')).toBe(
      true,
    );
  });

  it('is not met by a transform that renames only at the root (the nested case discriminates)', () => {
    const nested = fixture.cases.find((c) => c.name.startsWith('nested:'))!;
    const rootOnly = applyApiShape(
      nested.input,
      nested.struct!,
      { ...realApi, memberOverrides: {} },
      real,
    );
    expect(rootOnly).not.toEqual(nested.output);
  });
});

describe('loadApiNames', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-api-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads the two tables and refuses a file that lacks one', () => {
    const p = path.join(dir, 'api-names.json');
    fs.writeFileSync(p, JSON.stringify(FIXTURE_API_NAMES));
    expect(loadApiNames(p)).toEqual(FIXTURE_API_NAMES);
    fs.writeFileSync(p, JSON.stringify({ memberOverrides: {} }));
    expect(() => loadApiNames(p)).toThrow('api-names.json: missing table "reshapes"');
  });

  it.each<[string, unknown, string]>([
    [
      'a file that is an array',
      [],
      'api-names.json: must be an object with memberOverrides and reshapes tables',
    ],
    [
      'a table that is an array',
      { memberOverrides: [], reshapes: {} },
      'api-names.json: table "memberOverrides" must be an object',
    ],
    [
      'an override table that is not an object',
      { memberOverrides: { Label: 'Txt' }, reshapes: {} },
      'api-names.json: memberOverrides "Label" must be an object of strings',
    ],
    [
      'an override that is not a string',
      { memberOverrides: { Label: { Text: 3 } }, reshapes: {} },
      'api-names.json: memberOverrides "Label" must be an object of strings',
    ],
    [
      'a reshape that is not an object',
      { memberOverrides: {}, reshapes: { Widget: 'x' } },
      'api-names.json: reshape "Widget" must be an object with nestUnder and members',
    ],
    [
      'a members value that is not an array',
      { memberOverrides: {}, reshapes: { Widget: { nestUnder: 'Widget', members: 'Definition' } } },
      'api-names.json: reshape "Widget": members must be an array of strings',
    ],
    [
      'a member that is not a string',
      { memberOverrides: {}, reshapes: { Widget: { nestUnder: 'Widget', members: [1] } } },
      'api-names.json: reshape "Widget": members must be an array of strings',
    ],
    [
      'an unknown top-level key',
      { memberOverrides: {}, reshapes: {}, extra: {} },
      'api-names.json: unknown key "extra"; expected memberOverrides, reshapes and rootStructKeys',
    ],
    [
      'an unknown key inside a reshape entry',
      {
        memberOverrides: {},
        reshapes: { Widget: { nestUnder: 'Widget', members: ['Definition'], nest: 'x' } },
      },
      'api-names.json: reshape "Widget": unknown key "nest"; expected nestUnder and members',
    ],
  ])('refuses %s', (_label, body, message) => {
    const p = path.join(dir, 'api-names.json');
    fs.writeFileSync(p, JSON.stringify(body));
    expect(() => loadApiNames(p)).toThrow(message);
  });

  it('returns rootStructKeys when the file has it', () => {
    const p = path.join(dir, 'api-names.json');
    const withKeys = { ...FIXTURE_API_NAMES, rootStructKeys: ['WidgetResource'] };
    fs.writeFileSync(p, JSON.stringify(withKeys));
    expect(loadApiNames(p)).toEqual(withKeys);
  });

  // toEqual reads a property whose value is undefined as absent, so the absence is asserted with `in`.
  it('returns no rootStructKeys property when the file has no such key', () => {
    const p = path.join(dir, 'api-names.json');
    fs.writeFileSync(p, JSON.stringify(FIXTURE_API_NAMES));
    const loaded = loadApiNames(p);
    expect('rootStructKeys' in loaded).toBe(false);
    expect(loaded).toEqual(FIXTURE_API_NAMES);
  });

  // An Error argument makes toThrow compare the whole message; a string matches any message that contains it.
  it.each<[string, unknown]>([
    ['a string', 'WidgetResource'],
    ['an array holding a number', [1]],
  ])('refuses a rootStructKeys value that is %s', (_label, keys) => {
    const p = path.join(dir, 'api-names.json');
    fs.writeFileSync(p, JSON.stringify({ ...FIXTURE_API_NAMES, rootStructKeys: keys }));
    expect(() => loadApiNames(p)).toThrow(
      new Error('api-names.json: "rootStructKeys" must be an array of strings'),
    );
  });
});

describe('the committed api-names.json against the committed schemas', () => {
  const root = path.join(__dirname, '..');
  let real: Model;
  // In beforeAll so a refused refresh fails these cases, not the whole file at collection.
  beforeAll(() => {
    real = buildModel(
      loadSchemas(
        path.join(root, 'schemas'),
        path.join(root, 'overrides.json'),
        path.join(root, 'variants.json'),
      ),
    );
  });
  const committed = path.join(root, 'api-names.json');

  it('is accepted by the checker, and names the entries the public API reference states', () => {
    const names = loadApiNames(committed);
    expect(() => checkApiNames(real, names)).not.toThrow();
    expect(names.memberOverrides['ScheduleFrequency']).toEqual({ TimeZone: 'Timezone' });
    expect(names.reshapes['Topic']!.members).toEqual([
      'ConfigOptions',
      'DataSets',
      'Description',
      'Name',
      'UserExperienceVersion',
    ]);
    // CreateTopicV2 and UpdateTopicV2 nest the same way, with the four members of TopicV2Details
    // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopicV2.html).
    expect(names.reshapes['TopicV2']).toEqual({
      nestUnder: 'Topic',
      members: ['DataSetRelations', 'DataSets', 'Description', 'Name'],
    });
  });

  // The reshape moves the members it lists under `Topic` and leaves every other member of the root where it is. A writable member
  // that is neither listed there nor placed on purpose is a member whose level nobody chose: a request that carried it beside
  // `Topic` would be refused by the API or would lose it. So each topic root's writable members (every member but the read-only
  // ones) must be exactly the moved ones, the ones the API pages leave beside `Topic`, and the ones no create or update request
  // carries at all. A member a later schema adds to either root fails here until it is placed.
  describe('every writable member of a topic root struct is placed, and no listed member is missing from the root', () => {
    const writableMembers = (short: string): string[] => {
      const resource = real.resources.find((r) => r.short === short)!;
      const struct = real.structs.find((s) => s.name === resource.structName)!;
      const readOnly = new Set(resource.readOnlyProperties);
      return struct.members
        .map((m) => m.cfnName)
        .filter((name) => !readOnly.has(name))
        .sort();
    };
    /** The members that no list places, and the placed members the root does not have. */
    const compare = (members: string[], placed: string[]) => ({
      unplaced: members.filter((m) => !placed.includes(m)),
      absent: placed.filter((m) => !members.includes(m)),
    });
    const beside = ['AwsAccountId', 'CustomInstructions', 'FolderArns', 'Tags', 'TopicId'];
    const rows: [string, { beside: string[]; carriedByNoRequest: string[] }][] = [
      // CreateTopic: five members nest under Topic, and CustomInstructions, FolderArns, Tags and the ids sit beside it
      // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopic.html).
      ['Topic', { beside, carriedByNoRequest: [] }],
      // CreateTopicV2: four members nest under Topic, and CustomInstructions, FolderArns, Tags and the ids sit beside it
      // (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTopicV2.html). Neither the create nor the update request
      // takes Permissions: the CloudFormation resource has the property, and the grants are the separate UpdateTopicPermissionsV2
      // request (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_UpdateTopicPermissionsV2.html).
      ['TopicV2', { beside, carriedByNoRequest: ['Permissions'] }],
    ];

    it.each(rows)('%s: its writable members are placed exactly', (short, lists) => {
      const moved = loadApiNames(committed).reshapes[short]!.members;
      const placed = [...moved, ...lists.beside, ...lists.carriedByNoRequest].sort();
      // `compare` names a member no list places and a listed member the root lacks, but it reads sets. Both lists are sorted,
      // so the equality below also refuses a member placed twice (under `Topic` and beside it), which no request can carry.
      expect(compare(writableMembers(short), placed)).toEqual({ unplaced: [], absent: [] });
      expect(placed).toEqual(writableMembers(short));
    });

    it('reports a member no list places and a listed member the root lacks (control)', () => {
      const members = writableMembers('TopicV2');
      expect(compare(members, members)).toEqual({ unplaced: [], absent: [] });
      expect(compare([...members, 'Planted'], members)).toEqual({
        unplaced: ['Planted'],
        absent: [],
      });
      expect(compare(members.slice(1), members)).toEqual({ unplaced: [], absent: [members[0]] });
      // A member placed twice reads as placed to `compare`, and the sorted-list equality refuses it.
      const twice = [...members, members[0]!].sort();
      expect(compare(members, twice)).toEqual({ unplaced: [], absent: [] });
      expect(twice).not.toEqual(members);
      // The read-only members are the ones left out: Arn is a member of both roots and is in no list.
      expect(members).not.toContain('Arn');
      expect(
        real.structs.find((s) => s.name === 'TopicV2Resource')!.members.map((m) => m.cfnName),
      ).toContain('Arn');
    });
  });

  it('refuses a copy with a misspelled member (control)', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-api-real-'));
    try {
      const planted = JSON.parse(fs.readFileSync(committed, 'utf8'));
      planted.memberOverrides.ScheduleFrequency = { TimeZon: 'Timezone' };
      const file = path.join(copy, 'api-names.json');
      fs.writeFileSync(file, JSON.stringify(planted));
      expect(() => checkApiNames(real, loadApiNames(file))).toThrow(
        'api-names.json: "ScheduleFrequency.TimeZon" is not a member of ScheduleFrequency',
      );
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });
});

// The fixture's resource is Widget, so its root struct is WidgetResource. A schema definition of that name is generated as
// WidgetResourceItem, and api-names.json names a struct by its name in the model.
describe('api-names.json and a definition named like the resource root struct', () => {
  // Built inside each case, so a loader that refuses the fixture fails these cases and not the whole file.
  const renamedModel = (): Model =>
    buildModel(
      loadFixture((s) => ({
        ...s,
        definitions: {
          ...s.definitions,
          WidgetResource: {
            type: 'object',
            additionalProperties: false,
            properties: { ResourceArn: { type: 'string' }, Label: { $ref: '#/definitions/Label' } },
          },
        },
        properties: {
          ...s.properties,
          Resources: { type: 'array', items: { $ref: '#/definitions/WidgetResource' } },
        },
      })),
    );
  const tables: ApiNames = {
    memberOverrides: { WidgetResourceItem: { ResourceArn: 'Arn' } },
    reshapes: {},
  };

  it('takes an override keyed by the generated name, and refuses the schema name, which names the root struct', () => {
    const m = renamedModel();
    expect(() => checkApiNames(m, tables)).not.toThrow();
    expect(() =>
      checkApiNames(m, {
        memberOverrides: { WidgetResource: { ResourceArn: 'Arn' } },
        reshapes: {},
      }),
    ).toThrow('api-names.json: "WidgetResource.ResourceArn" is not a member of WidgetResource');
  });

  it('renames a member inside the renamed struct when one call shapes from the root, in both transforms', () => {
    const m = renamedModel();
    checkApiNames(m, tables);
    const input = {
      WidgetId: 'w',
      Resources: [{ ResourceArn: 'a1' }, { ResourceArn: 'a2', Label: { Text: 't' } }],
    };
    const expected = {
      WidgetId: 'w',
      Resources: [{ Arn: 'a1' }, { Arn: 'a2', Label: { Text: 't' } }],
    };
    expect(applyApiShape(input, 'WidgetResource', tables, m)).toEqual(expected);
    const inMemory: ApiShapeTables = {
      overridesCfn: tables.memberOverrides,
      reshapes: tables.reshapes,
      walk: buildApiShapeWalk(m, tables),
      roots: buildApiResourceRoots(m),
    };
    expect(inMemory.walk).toEqual({
      WidgetResource: { Resources: { struct: 'WidgetResourceItem', wrap: ['array'] } },
    });
    expect(inMemory.roots).toEqual({ Widget: 'WidgetResource' });
    expect(applyApiShapeFromTables(input, 'Widget', inMemory)).toEqual(expected);
    expect(applyApiShapeFromTables(input, 'Widget', tablesOfEmitted(emitNames(m, tables)))).toEqual(
      expected,
    );
  });

  // The renamed struct and the root struct both have a member WidgetId. A struct key of api-names.json is a name in the model,
  // so the schema name is the root struct's key. An entry the root struct accepts under it may have been written for the
  // definition before the rename, so it is refused as ambiguous unless rootStructKeys lists the key; with the key listed, its
  // override renames the root struct's member, never the renamed struct's.
  const sharedMemberModel = (): Model =>
    buildModel(
      loadFixture((s) => ({
        ...s,
        definitions: {
          ...s.definitions,
          WidgetResource: {
            type: 'object',
            additionalProperties: false,
            properties: { ResourceArn: { type: 'string' }, WidgetId: { type: 'string' } },
          },
        },
        properties: {
          ...s.properties,
          Resources: { type: 'array', items: { $ref: '#/definitions/WidgetResource' } },
        },
      })),
    );

  /** The refusal of `{ WidgetResource: { WidgetId: 'Id' } }` in sharedMemberModel when rootStructKeys does not list the key. */
  const AMBIGUOUS_WIDGET_ID =
    'api-names.json: memberOverrides "WidgetResource" is ambiguous: it names the root struct of resource Widget, and the schema definition "WidgetResource" is generated as "WidgetResourceItem", which also has WidgetId; rekey the entry to "WidgetResourceItem" if it is for the definition, or list "WidgetResource" in rootStructKeys if it is for the root struct';

  // Both structs have WidgetId, so the entry could be for either one, and the refusal names both ways to settle it.
  it('refuses as ambiguous an entry under the schema name whose members both structs have, and names the rekey and the opt-in', () => {
    const m = sharedMemberModel();
    expect(cfnNamesOf(m, 'WidgetResource')).toContain('WidgetId');
    expect(cfnNamesOf(m, 'WidgetResourceItem')).toContain('WidgetId');
    expect(
      messageOf(() =>
        checkApiNames(m, { memberOverrides: { WidgetResource: { WidgetId: 'Id' } }, reshapes: {} }),
      ),
    ).toBe(AMBIGUOUS_WIDGET_ID);
  });

  it('applies an override keyed by the schema name to the root struct, not to the renamed struct with the same member, when rootStructKeys lists the key', () => {
    const m = sharedMemberModel();
    const byRoot: ApiNames = {
      memberOverrides: { WidgetResource: { WidgetId: 'Id' } },
      reshapes: {},
      rootStructKeys: ['WidgetResource'],
    };
    expect(() => checkApiNames(m, byRoot)).not.toThrow();
    const input = { WidgetId: 'w', Resources: [{ WidgetId: 'r', ResourceArn: 'a' }] };
    const expected = { Id: 'w', Resources: [{ WidgetId: 'r', ResourceArn: 'a' }] };
    expect(applyApiShape(input, 'WidgetResource', byRoot, m)).toEqual(expected);
    expect(applyApiShapeFromTables(input, 'Widget', tablesOfEmitted(emitNames(m, byRoot)))).toEqual(
      expected,
    );
  });

  // The rekey the refusal names: under the generated name the entry is the renamed struct's, needs no opt-in, and leaves the
  // root struct's WidgetId as it is.
  it('applies an override keyed by the generated name to the renamed struct only, with no opt-in, when both structs have the member', () => {
    const m = sharedMemberModel();
    const byItem: ApiNames = {
      memberOverrides: { WidgetResourceItem: { WidgetId: 'Id' } },
      reshapes: {},
    };
    expect(() => checkApiNames(m, byItem)).not.toThrow();
    const input = { WidgetId: 'w', Resources: [{ WidgetId: 'r', ResourceArn: 'a' }] };
    const expected = { WidgetId: 'w', Resources: [{ Id: 'r', ResourceArn: 'a' }] };
    expect(applyApiShape(input, 'WidgetResource', byItem, m)).toEqual(expected);
    expect(applyApiShapeFromTables(input, 'Widget', tablesOfEmitted(emitNames(m, byItem)))).toEqual(
      expected,
    );
  });

  // Nothing is written from rootStructKeys. names.ts is the text of the empty tables with the two override tables of an entry for
  // the root struct, the text the same entry gave before it needed the opt-in. The walk stays empty: no member of the root struct
  // leads to a struct with an entry.
  it('writes for a key listed in rootStructKeys the text of the empty tables with its overrides, and nothing of rootStructKeys', () => {
    const m = sharedMemberModel();
    const byRoot: ApiNames = {
      memberOverrides: { WidgetResource: { WidgetId: 'Id' } },
      reshapes: {},
      rootStructKeys: ['WidgetResource'],
    };
    const camelHead =
      'export const API_MEMBER_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n';
    const cfnHead =
      'export const API_MEMBER_OVERRIDES_CFN: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n';
    const empty = emitNames(m, EMPTY_API_NAMES);
    expect(empty).toContain(`${camelHead}};`);
    expect(empty).toContain(`${cfnHead}};`);
    const text = emitNames(m, byRoot);
    expect(text).toBe(
      empty
        .replace(`${camelHead}};`, `${camelHead}  WidgetResource: { widgetId: 'Id' },\n};`)
        .replace(`${cfnHead}};`, `${cfnHead}  WidgetResource: { WidgetId: 'Id' },\n};`),
    );
    // The pattern also matches rootStructKeys.
    expect(text).not.toMatch(/rootstruct/i);
  });

  it('refuses the ambiguous entry when names.ts is written, because emitNames checks the tables first', () => {
    const m = sharedMemberModel();
    expect(
      messageOf(() =>
        emitNames(m, { memberOverrides: { WidgetResource: { WidgetId: 'Id' } }, reshapes: {} }),
      ),
    ).toBe(AMBIGUOUS_WIDGET_ID);
  });

  /** The message of the error `run` throws, or '' when it returns. */
  const messageOf = (run: () => unknown): string => {
    try {
      run();
    } catch (err) {
      return (err as Error).message;
    }
    return '';
  };
  const structOf = (m: Model, name: string) => m.structs.find((s) => s.name === name)!;
  const cfnNamesOf = (m: Model, name: string) => structOf(m, name).members.map((x) => x.cfnName);

  // ResourceArn is a member of the renamed struct and not of the root struct. Filed under the schema name, the entry names the
  // root struct and is refused there, and the refusal says which name an entry for the definition is filed under.
  it('refuses under the schema name a member only the renamed struct has, and names the generated name to file it under', () => {
    const m = sharedMemberModel();
    expect(cfnNamesOf(m, 'WidgetResource')).not.toContain('ResourceArn');
    expect(cfnNamesOf(m, 'WidgetResourceItem')).toContain('ResourceArn');
    expect(structOf(m, 'WidgetResourceItem').schemaName).toBe('WidgetResource');
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResource: { ResourceArn: 'Arn' } },
          reshapes: {},
        }),
      ),
    ).toBe(
      'api-names.json: "WidgetResource.ResourceArn" is not a member of WidgetResource; the schema definition "WidgetResource" is generated as "WidgetResourceItem": file it under that name',
    );
  });

  it('takes the same member filed under the generated name, and renames it in the renamed struct (control)', () => {
    const m = sharedMemberModel();
    const byItem: ApiNames = {
      memberOverrides: { WidgetResourceItem: { ResourceArn: 'Arn' } },
      reshapes: {},
    };
    expect(() => checkApiNames(m, byItem)).not.toThrow();
    expect(
      applyApiShape({ ResourceArn: 'a', WidgetId: 'r' }, 'WidgetResourceItem', byItem, m),
    ).toEqual({ Arn: 'a', WidgetId: 'r' });
    const input = { WidgetId: 'w', Resources: [{ ResourceArn: 'a', WidgetId: 'r' }] };
    expect(applyApiShape(input, 'WidgetResource', byItem, m)).toEqual({
      WidgetId: 'w',
      Resources: [{ Arn: 'a', WidgetId: 'r' }],
    });
  });

  // WidgetIdd is a typo: neither the root struct nor the renamed struct has it, so the entry is refused under either name. The
  // refusal says how the definition is generated and does not say to file the entry under the generated name.
  it('refuses under the schema name a member neither struct has, and names the generated name without sending the entry there', () => {
    const m = sharedMemberModel();
    expect(cfnNamesOf(m, 'WidgetResource')).not.toContain('WidgetIdd');
    expect(cfnNamesOf(m, 'WidgetResourceItem')).not.toContain('WidgetIdd');
    const message = messageOf(() =>
      checkApiNames(m, { memberOverrides: { WidgetResource: { WidgetIdd: 'Id' } }, reshapes: {} }),
    );
    expect(message).toBe(
      'api-names.json: "WidgetResource.WidgetIdd" is not a member of WidgetResource; the schema definition "WidgetResource" is generated as "WidgetResourceItem"',
    );
    expect(message).not.toContain('file it under');
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResourceItem: { WidgetIdd: 'Id' } },
          reshapes: {},
        }),
      ),
    ).toBe('api-names.json: "WidgetResourceItem.WidgetIdd" is not a member of WidgetResourceItem');
  });

  // Must-not-flag: the tail belongs to the struct key that is the schema name of a renamed struct. The renamed struct's own name,
  // and any other struct, keep the plain refusal for a member they lack.
  it('keeps the plain refusal for a member another struct key lacks, the renamed struct included', () => {
    const m = sharedMemberModel();
    expect(structOf(m, 'WidgetResourceItem').schemaName).toBe('WidgetResource');
    expect(cfnNamesOf(m, 'WidgetResourceItem')).not.toContain('Definition');
    for (const [struct, member] of [
      ['WidgetResourceItem', 'Definition'],
      ['Label', 'ResourceArn'],
    ] as const) {
      expect(
        messageOf(() =>
          checkApiNames(m, { memberOverrides: { [struct]: { [member]: 'Other' } }, reshapes: {} }),
        ),
      ).toBe(`api-names.json: "${struct}.${member}" is not a member of ${struct}`);
    }
  });

  // Must-not-flag: with no definition renamed, the schema name is only the root struct's name.
  it('keeps the plain refusal under the root struct name when no definition was renamed', () => {
    expect(model.structs.some((s) => 'schemaName' in s)).toBe(false);
    expect(model.enums.some((e) => 'schemaName' in e)).toBe(false);
    expect(
      messageOf(() =>
        checkApiNames(model, {
          memberOverrides: { WidgetResource: { ResourceArn: 'Arn' } },
          reshapes: {},
        }),
      ),
    ).toBe('api-names.json: "WidgetResource.ResourceArn" is not a member of WidgetResource');
  });

  // Must-not-flag: only the refusal of a member the root struct lacks gets the tail. The other refusals of the same key read as
  // they did.
  it.each<[string, Record<string, string>, string]>([
    [
      'an override that equals the CloudFormation name',
      { WidgetId: 'WidgetId' },
      'api-names.json: "WidgetResource.WidgetId" override equals the CloudFormation name; remove it',
    ],
    ['an empty table', {}, 'api-names.json: memberOverrides "WidgetResource" is empty; remove it'],
    [
      'a spelling that is not PascalCase',
      { WidgetId: 'id' },
      'api-names.json: "WidgetResource.WidgetId" API spelling "id" is not PascalCase',
    ],
    [
      'a spelling that is another member of the root struct',
      { WidgetId: 'Arn' },
      'api-names.json: "WidgetResource.WidgetId" API spelling "Arn" is also a member of WidgetResource',
    ],
  ])('keeps the plain refusal for %s under the schema name', (_label, table, message) => {
    const m = sharedMemberModel();
    expect(structOf(m, 'WidgetResourceItem').schemaName).toBe('WidgetResource');
    expect(
      messageOf(() =>
        checkApiNames(m, { memberOverrides: { WidgetResource: table }, reshapes: {} }),
      ),
    ).toBe(message);
  });

  /** The fixture with a definition WidgetResource of this shape, referenced from the resource, so the loader renames it. */
  const loadRenamedDefinition = (definition: SchemaNode) =>
    loadFixture((s) => ({
      ...s,
      definitions: { ...s.definitions, WidgetResource: definition },
      properties: { ...s.properties, Resources: { $ref: '#/definitions/WidgetResource' } },
    }));

  // A renamed enum is a type under its generated name, as a renamed struct is, so the refusal of an entry under its schema name
  // names the generated name too. It does not say to file the entry there: an enum has no members and memberOverrides names
  // structs only, so the entry is refused under the generated name as well.
  it('refuses under the schema name a member the root struct lacks, and names the generated name, when the renamed definition is an enum', () => {
    const loaded = loadRenamedDefinition({ type: 'string', enum: ['TOPIC', 'DASHBOARD'] });
    expect(loaded.renamed).toEqual(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const m = buildModel(loaded);
    const renamedEnum = m.enums.find((e) => e.name === 'WidgetResourceItem');
    expect(renamedEnum?.schemaName).toBe('WidgetResource');
    expect(m.structs.some((s) => s.name === 'WidgetResourceItem')).toBe(false);
    expect(cfnNamesOf(m, 'WidgetResource')).not.toContain('ResourceArn');
    const message = messageOf(() =>
      checkApiNames(m, {
        memberOverrides: { WidgetResource: { ResourceArn: 'Arn' } },
        reshapes: {},
      }),
    );
    expect(message).toBe(
      'api-names.json: "WidgetResource.ResourceArn" is not a member of WidgetResource; the schema definition "WidgetResource" is generated as "WidgetResourceItem"',
    );
    expect(message).not.toContain('file it under');
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResourceItem: { ResourceArn: 'Arn' } },
          reshapes: {},
        }),
      ),
    ).toBe('api-names.json: memberOverrides names unknown struct "WidgetResourceItem"');
  });

  // Must-not-flag: a renamed map definition is inlined where it is referenced and builds no type, so no type carries the schema
  // name and the plain refusal stands.
  it('keeps the plain refusal under the schema name when the renamed definition is a map, which builds no type', () => {
    const loaded = loadRenamedDefinition({
      type: 'object',
      additionalProperties: false,
      patternProperties: { '^[a-z]+$': { $ref: '#/definitions/Label' } },
    });
    expect(loaded.renamed).toEqual(new Map([['WidgetResource', 'WidgetResourceItem']]));
    const m = buildModel(loaded);
    expect(m.structs.some((s) => s.name === 'WidgetResourceItem')).toBe(false);
    expect(m.enums.some((e) => e.name === 'WidgetResourceItem')).toBe(false);
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResource: { ResourceArn: 'Arn' } },
          reshapes: {},
        }),
      ),
    ).toBe('api-names.json: "WidgetResource.ResourceArn" is not a member of WidgetResource');
  });

  // Over the cases above: a tail names a type the model has, a struct or an enum under the generated name, and it says to file
  // the entry under that name only when the same entry passes there.
  it.each<[string, () => Model, Record<string, string>, number]>([
    ['a member only the renamed struct has', sharedMemberModel, { ResourceArn: 'Arn' }, 1],
    ['a member neither struct has', sharedMemberModel, { WidgetIdd: 'Id' }, 1],
    [
      'a renamed enum',
      () => buildModel(loadRenamedDefinition({ type: 'string', enum: ['TOPIC', 'DASHBOARD'] })),
      { ResourceArn: 'Arn' },
      1,
    ],
    [
      'a renamed map',
      () =>
        buildModel(
          loadRenamedDefinition({
            type: 'object',
            additionalProperties: false,
            patternProperties: { '^[a-z]+$': { $ref: '#/definitions/Label' } },
          }),
        ),
      { ResourceArn: 'Arn' },
      0,
    ],
  ])(
    'names only a type of the model in the tail, and says to file the entry there only when it passes there: %s',
    (_label, build, table, tails) => {
      const m = build();
      const message = messageOf(() =>
        checkApiNames(m, { memberOverrides: { WidgetResource: table }, reshapes: {} }),
      );
      const named = [...message.matchAll(/is generated as "(\w+)"/g)].map((x) => x[1]!);
      expect(named).toHaveLength(tails);
      const types = [...m.structs, ...m.enums].map((x) => x.name);
      for (const name of named) expect(types).toContain(name);
      const advised = [...message.matchAll(/is generated as "(\w+)": file it under that name/g)];
      for (const [, generated] of advised) {
        expect(() =>
          checkApiNames(m, { memberOverrides: { [generated!]: table }, reshapes: {} }),
        ).not.toThrow();
      }
    },
  );

  // Resources is a member of the root struct and not of the renamed struct. The refusal names what the definition lacks and does
  // not offer the rekey, which would be refused as an unknown member; listing the key still settles it.
  it('refuses as ambiguous an entry under the schema name holding a member only the root struct has, without offering the rekey, and takes it with the opt-in', () => {
    const m = sharedMemberModel();
    expect(cfnNamesOf(m, 'WidgetResource')).toContain('Resources');
    expect(cfnNamesOf(m, 'WidgetResourceItem')).not.toContain('Resources');
    const memberOverrides = { WidgetResource: { Resources: 'ResourceList' } };
    expect(messageOf(() => checkApiNames(m, { memberOverrides, reshapes: {} }))).toBe(
      'api-names.json: memberOverrides "WidgetResource" is ambiguous: it names the root struct of resource Widget, and the schema definition "WidgetResource" is generated as "WidgetResourceItem", which does not have Resources; rekeying the entry to "WidgetResourceItem" would be refused as an unknown member, which shows the entry is stale for the definition; list "WidgetResource" in rootStructKeys if it is for the root struct',
    );
    expect(() =>
      checkApiNames(m, { memberOverrides, reshapes: {}, rootStructKeys: ['WidgetResource'] }),
    ).not.toThrow();
  });

  // The refusal names only the members of the entry the renamed struct lacks: WidgetId, which both structs have, is left out,
  // and two lacking members are listed in sorted order.
  it('names in the ambiguity refusal only the members of the entry the renamed struct lacks, sorted', () => {
    const m = sharedMemberModel();
    expect(cfnNamesOf(m, 'WidgetResourceItem').sort()).toEqual(['ResourceArn', 'WidgetId']);
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResource: { WidgetId: 'Id', Resources: 'ResourceList' } },
          reshapes: {},
        }),
      ),
    ).toBe(
      'api-names.json: memberOverrides "WidgetResource" is ambiguous: it names the root struct of resource Widget, and the schema definition "WidgetResource" is generated as "WidgetResourceItem", which does not have Resources; rekeying the entry to "WidgetResourceItem" would be refused as an unknown member, which shows the entry is stale for the definition; list "WidgetResource" in rootStructKeys if it is for the root struct',
    );
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: {
            WidgetResource: { WidgetId: 'Id', Resources: 'ResourceList', Definition: 'Spec' },
          },
          reshapes: {},
        }),
      ),
    ).toBe(
      'api-names.json: memberOverrides "WidgetResource" is ambiguous: it names the root struct of resource Widget, and the schema definition "WidgetResource" is generated as "WidgetResourceItem", which does not have Definition, Resources; rekeying the entry to "WidgetResourceItem" would be refused as an unknown member, which shows the entry is stale for the definition; list "WidgetResource" in rootStructKeys if it is for the root struct',
    );
  });

  // The renamed struct has a second member of the root struct, AwsAccountId, beside WidgetId.
  const twoSharedMembersModel = (): Model =>
    buildModel(
      loadFixture((s) => ({
        ...s,
        definitions: {
          ...s.definitions,
          WidgetResource: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ResourceArn: { type: 'string' },
              WidgetId: { type: 'string' },
              AwsAccountId: { type: 'string' },
            },
          },
        },
        properties: {
          ...s.properties,
          Resources: { type: 'array', items: { $ref: '#/definitions/WidgetResource' } },
        },
      })),
    );

  it('lists every member of the entry, sorted, when the renamed struct has them all', () => {
    const m = twoSharedMembersModel();
    for (const struct of ['WidgetResource', 'WidgetResourceItem']) {
      expect(cfnNamesOf(m, struct)).toEqual(expect.arrayContaining(['AwsAccountId', 'WidgetId']));
    }
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResource: { WidgetId: 'Id', AwsAccountId: 'AccountId' } },
          reshapes: {},
        }),
      ),
    ).toBe(
      'api-names.json: memberOverrides "WidgetResource" is ambiguous: it names the root struct of resource Widget, and the schema definition "WidgetResource" is generated as "WidgetResourceItem", which also has AwsAccountId, WidgetId; rekey the entry to "WidgetResourceItem" if it is for the definition, or list "WidgetResource" in rootStructKeys if it is for the root struct',
    );
  });

  // What the refusal says of the rekey when the renamed struct lacks a member holds: under the generated name the entry is
  // refused as naming a member that struct does not have.
  it('refuses under the generated name an entry holding a member only the root struct has, as the ambiguity refusal says', () => {
    const m = sharedMemberModel();
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResourceItem: { Resources: 'ResourceList' } },
          reshapes: {},
        }),
      ),
    ).toBe('api-names.json: "WidgetResourceItem.Resources" is not a member of WidgetResourceItem');
  });

  // Must-not-flag: a renamed enum has no members and a renamed map builds no type, so no struct under the generated name could
  // take the entry and the key is not ambiguous. A check that also looked at the model's enums, or at the loader's renames,
  // would refuse these.
  it.each<[string, SchemaNode]>([
    ['an enum', { type: 'string', enum: ['TOPIC', 'DASHBOARD'] }],
    [
      'a map',
      {
        type: 'object',
        additionalProperties: false,
        patternProperties: { '^[a-z]+$': { $ref: '#/definitions/Label' } },
      },
    ],
  ])(
    'takes with no opt-in an entry the root struct accepts under the schema name when the renamed definition is %s',
    (_label, definition) => {
      const loaded = loadRenamedDefinition(definition);
      expect(loaded.renamed).toEqual(new Map([['WidgetResource', 'WidgetResourceItem']]));
      const m = buildModel(loaded);
      expect(m.structs.some((s) => s.name === 'WidgetResourceItem')).toBe(false);
      expect(() =>
        checkApiNames(m, { memberOverrides: { WidgetResource: { WidgetId: 'Id' } }, reshapes: {} }),
      ).not.toThrow();
    },
  );

  // A key listed in rootStructKeys must be ambiguous, so an opt-in that outlives the rename or the entry is refused.
  it.each<[string, () => Model, ApiNames['memberOverrides'], string]>([
    [
      'no definition was renamed',
      () => model,
      { WidgetResource: { WidgetId: 'Id' } },
      'api-names.json: rootStructKeys lists "WidgetResource", which no renamed definition makes ambiguous; remove it',
    ],
    [
      'the entry was rekeyed to the generated name',
      sharedMemberModel,
      { WidgetResourceItem: { WidgetId: 'Id' } },
      'api-names.json: rootStructKeys lists "WidgetResource", but memberOverrides has no entry of that name; remove it',
    ],
    [
      'the renamed definition is an enum',
      () => buildModel(loadRenamedDefinition({ type: 'string', enum: ['TOPIC', 'DASHBOARD'] })),
      { WidgetResource: { WidgetId: 'Id' } },
      'api-names.json: rootStructKeys lists "WidgetResource", which no renamed definition makes ambiguous; remove it',
    ],
  ])('refuses a key in rootStructKeys as stale when %s', (_label, build, overrides, message) => {
    expect(
      messageOf(() =>
        checkApiNames(build(), {
          memberOverrides: overrides,
          reshapes: {},
          rootStructKeys: ['WidgetResource'],
        }),
      ),
    ).toBe(message);
  });

  // The opt-in settles the ambiguity and nothing else: when the root struct refuses an entry under a listed key, the refusal is
  // the one the entry gets with no key listed.
  it.each<[string, Record<string, string>, string]>([
    [
      'a member the root struct lacks',
      { ResourceArn: 'Arn' },
      'api-names.json: "WidgetResource.ResourceArn" is not a member of WidgetResource; the schema definition "WidgetResource" is generated as "WidgetResourceItem": file it under that name',
    ],
    [
      'an override that equals the CloudFormation name',
      { WidgetId: 'WidgetId' },
      'api-names.json: "WidgetResource.WidgetId" override equals the CloudFormation name; remove it',
    ],
    [
      'a spelling that is another member of the root struct',
      { WidgetId: 'Arn' },
      'api-names.json: "WidgetResource.WidgetId" API spelling "Arn" is also a member of WidgetResource',
    ],
  ])('keeps the refusal of %s under a key rootStructKeys lists', (_label, table, message) => {
    const m = sharedMemberModel();
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResource: table },
          reshapes: {},
          rootStructKeys: ['WidgetResource'],
        }),
      ),
    ).toBe(message);
  });

  // The ambiguity check runs after every other check, so an ambiguous entry whose API spelling clashes is refused for the clash,
  // and once the clash is fixed it is refused as ambiguous. The plain refusals of the same key above hold for the same reason.
  it('refuses an ambiguous entry whose spelling clashes with the clash text, and as ambiguous once the clash is fixed', () => {
    const m = sharedMemberModel();
    expect(cfnNamesOf(m, 'WidgetResource')).toContain('Arn');
    const refusal = (spelling: string) =>
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResource: { WidgetId: spelling } },
          reshapes: {},
        }),
      );
    expect(refusal('Arn')).toBe(
      'api-names.json: "WidgetResource.WidgetId" API spelling "Arn" is also a member of WidgetResource',
    );
    expect(refusal('Id')).toBe(AMBIGUOUS_WIDGET_ID);
  });

  // The stale keys of rootStructKeys are refused after every entry is checked, so an unlisted ambiguous entry is refused first.
  it('refuses an unlisted ambiguous entry before a stale key in rootStructKeys', () => {
    const m = sharedMemberModel();
    expect(
      messageOf(() =>
        checkApiNames(m, {
          memberOverrides: { WidgetResource: { WidgetId: 'Id' } },
          reshapes: {},
          rootStructKeys: ['Label'],
        }),
      ),
    ).toBe(AMBIGUOUS_WIDGET_ID);
  });
});
