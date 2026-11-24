// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any */
import * as fs from 'node:fs';
import * as vm from 'node:vm';
import { LINEAGE_PAGE, encodeLineage, inlineScripts, lineagePayload } from '../src';
import type { SwimlaneData } from '../src';
import { graph } from './fixtures/graph';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pako = require('pako');

/**
 * Runs the lineage page's own inline script in a node:vm sandbox against counting stubs, so the
 * caps are measured everywhere (no browser needed). A global the script needs and the sandbox
 * lacks shows as a ReferenceError, never as a false pass.
 */
interface Run {
  state: string | null;
  message: string;
  appends: number;
  byClass: { [cls: string]: number };
}

const script = () => inlineScripts(fs.readFileSync(LINEAGE_PAGE, 'utf8'))[0];

function run(fragment: string): Run {
  const result: Run = { state: null, message: '', appends: 0, byClass: {} };
  const node: any = {
    append: () => {
      result.appends++;
      return node;
    },
    attr: (name: string, value: string) => {
      if (name === 'class') result.byClass[value] = (result.byClass[value] ?? 0) + 1;
      return node;
    },
    text: () => node,
  };
  const statusStub = {
    setAttribute: (_name: string, value: string) => {
      result.state = value;
    },
    set textContent(value: string) {
      result.message = value;
    },
  };
  const sandbox = {
    location: { hash: fragment },
    URLSearchParams,
    Uint8Array,
    Map,
    Set,
    Math,
    JSON,
    String,
    Array,
    atob,
    document: {
      getElementById: (id: string) => (id === 'status' ? statusStub : { textContent: '' }),
    },
    pako,
    d3: { select: () => node },
  };
  vm.runInNewContext(script(), sandbox);
  return result;
}

const step = { label: 'x', sub: '', layer: 'spice' };
const lane = (steps: unknown[] = [step]) => ({ name: 'a', title: 'a', dashboard: '', steps });

function data(parts: Partial<{ d: unknown[]; dashboards: unknown[]; topics: unknown[] }>) {
  return { d: [lane()], dashboards: [], topics: [], ...parts } as unknown as SwimlaneData;
}

/** Encodes with the producer's own encoder and refuses a payload the fragment cap would stop first. */
function fragment(payload: SwimlaneData): string {
  const encoded = encodeLineage(payload);
  expect(encoded.length).toBeLessThanOrEqual(2041);
  return '#v=1&l=' + encoded;
}

describe('the lineage viewer refuses a payload that is too large to draw', () => {
  test('a fragment under the 2041 cap that inflates to 493,000 empty steps is refused before anything is drawn', () => {
    const bomb = data({
      d: [{ name: 'a', title: 'a', dashboard: '', steps: Array(493000).fill({}) }],
    });
    const r = run(fragment(bomb));
    expect(r.state).toBe('bad-payload');
    expect(r.appends).toBe(0);
  });

  test('an inflated text over MAX_JSON is refused as too large', () => {
    const big = data({ d: [lane([{ label: 'a'.repeat(300000), sub: '', layer: 'spice' }])] });
    const r = run(fragment(big));
    expect(r.state).toBe('bad-payload');
    expect(r.message).toMatch(/too large/);
    expect(r.appends).toBe(0);
  });

  const dashboard = { name: 'd', id: 'd', sheets: [], nf: 0 };
  const topic = { name: 't', datasets: [] };
  const many = (n: number, item: unknown) => Array.from({ length: n }, () => item);
  const withSteps = (lanes: number, steps: number) =>
    data({ d: many(lanes, lane(many(steps, step))) });

  test.each([
    ['lanes', 256, 257, (n: number) => data({ d: many(n, lane()) })],
    ['steps per lane', 64, 65, (n: number) => withSteps(1, n)],
    ['steps in all', 4096, 4160, (n: number) => withSteps(n / 64, 64)],
    ['dashboards', 64, 65, (n: number) => data({ dashboards: many(n, dashboard) })],
    ['topics', 256, 257, (n: number) => data({ topics: many(n, topic) })],
    [
      'datasets per topic',
      256,
      257,
      (n: number) => data({ topics: [{ name: 't', datasets: many(n, 'a') }] }),
    ],
  ])('%s: %i draws, %i is refused', (_name, atCap, over, build) => {
    const drawn = run(fragment(build(atCap)));
    expect(drawn.state).toBe('drawn');
    expect(drawn.appends).toBeGreaterThan(0);
    const refused = run(fragment(build(over)));
    expect(refused.state).toBe('bad-payload');
    expect(refused.appends).toBe(0);
  });

  test.each([
    ['no label', [{ sub: 'x', layer: 'spice' }]],
    ['a numeric label', [{ label: 1, layer: 'spice', sub: '' }]],
    ['a null layer', [{ label: 'x', layer: null, sub: '' }]],
    ['an empty step', [{}]],
  ])('a step without a string label or layer is not a lineage payload: %s', (_name, steps) => {
    const r = run(fragment(data({ d: [lane(steps)] })));
    expect(r.state).toBe('bad-payload');
    expect(r.appends).toBe(0);
  });

  test("control: the producer's own payload draws one box per lane, step, dashboard and topic", () => {
    const payload = lineagePayload(graph, 'sales');
    const r = run(payload.encode());
    expect(r.state).toBe('drawn');
    expect(r.byClass.lane).toBe(payload.lanes.length);
    expect(r.byClass.step).toBe(payload.lanes.reduce((n, l) => n + l.steps.length, 0));
    expect(r.byClass.dashboard).toBe(payload.dashboards.length);
    expect(r.byClass.topic).toBe(payload.topics.length);
  });
});
