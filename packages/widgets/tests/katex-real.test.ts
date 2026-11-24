// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { widgetFunctions } from './harness';
import { recordArm } from './katex-gate';

type Katex = {
  renderToString(tex: string, options?: { [key: string]: unknown }): string;
  version: string;
};

function loadKatex(): Katex | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('katex') as Katex;
  } catch {
    return null;
  }
}

const katex = loadKatex();
if (!katex && process.env.CFQ_REQUIRE_KATEX === '1') {
  throw new Error('CFQ_REQUIRE_KATEX=1 but node_modules/katex is absent; run yarn install');
}
const arm = katex ? describe : describe.skip;

arm("the page's TeX through the real KaTeX", () => {
  const fns = widgetFunctions();
  const render = (tex: string) =>
    katex!.renderToString(tex, { displayMode: false, throwOnError: true });

  test('the installed KaTeX is the pinned 0.16.33', () => {
    expect(katex!.version).toBe('0.16.33');
  });

  test('a plain formula renders', () => {
    expect(render('\\frac{a}{b}')).toContain('class="katex"');
  });

  test('escTextChars makes a name with every text-mode special a valid \\text argument, and the name is readable in the output', () => {
    const name = 'Net_Sales & Tax #1 100% ^2 ~x $';
    const html = render(`\\text{${fns.escTextChars(name)}}`);
    for (const piece of ['Net_Sales', 'Tax', '#1', '100%', '$']) expect(html).toContain(piece);
  });

  test('an already-escaped special is not escaped twice', () => {
    expect(fns.escTextChars('a\\_b\\&c')).toBe('a\\_b\\&c');
    expect(() => render(`\\text{${fns.escTextChars('a\\_b\\&c')}}`)).not.toThrow();
  });

  test('prepareLatex resolves a chip reference into a colorbox KaTeX renders, on light and dark backgrounds', () => {
    const light = fns.prepareLatex('\\chipref{Units_Sold} \\times 2', '#FFFFFF');
    const dark = fns.prepareLatex('\\chipref{Units_Sold} \\times 2', '#232F3E');
    expect(light).toMatch(/^\\colorbox\{#[0-9A-F]{6}\}/);
    expect(light).not.toBe(dark);
    for (const tex of [light, dark]) expect(render(tex)).toContain('Units_Sold');
  });

  test('prepareLatex escapes \\text{...} bodies and splits OR conditions in cases into an array', () => {
    const tex = fns.prepareLatex(
      '\\begin{cases} 1 & \\text{if }a\\;\\text{OR}\\;b \\\\ 0 & \\text{otherwise} \\end{cases}',
      '#FFFFFF',
    );
    expect(tex).toContain('\\begin{array}{l}');
    expect(() => render(tex)).not.toThrow();
  });

  test('control: the real KaTeX refuses what the stub would have accepted', () => {
    expect(() => render('\\text{a_b}')).toThrow();
  });

  test('the arm records that it ran, so a required run cannot pass with it skipped', () => {
    recordArm('real-katex');
  });
});
