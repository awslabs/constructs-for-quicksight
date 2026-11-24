// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as zlib from 'node:zlib';
import {
  CONTENT_URL_MAX,
  ContentUrlTooLongError,
  FRAGMENT_PREFIX,
  MARGIN_WARNING_THRESHOLD,
  SwimlanePayload,
  decodeLineage,
  encodeLineage,
} from '../src';
import type { DashboardBox, Lane, SwimlaneData } from '../src';

const lane = (over: Partial<Lane> = {}): Lane => ({
  name: 'orders',
  title: 'Orders',
  steps: [
    { layer: 'redshift', label: 'orders', sub: 'sales' },
    { layer: 'spice', label: 'orders', sub: '12 cols' },
  ],
  dashboard: 'sales',
  ...over,
});
const dash = (): DashboardBox => ({
  name: 'Sales',
  id: 'sales',
  sheets: ['Overview', 'Detail'],
  nf: 2,
});
const payload = () =>
  new SwimlanePayload(
    [lane(), lane({ name: 'returns', title: 'Returns', flt: 1 })],
    [dash()],
    [{ name: 'Sales Q&A', datasets: ['orders'] }],
  );

describe('encodeLineage', () => {
  test('decodes back to the data it encoded', () => {
    const data = payload().toJSON();
    expect(decodeLineage(encodeLineage(data))).toEqual(data);
  });

  test('decodeLineage inverts encode(): the whole fragment decodes to the payload data, and a bare encoded string still decodes', () => {
    expect(decodeLineage(payload().encode())).toEqual(payload().toJSON());
    expect(decodeLineage(encodeLineage(payload().toJSON()))).toEqual(payload().toJSON());
  });

  test('decodeLineage refuses a fragment prefix other than #v=1&l= by name', () => {
    const encoded = encodeLineage(payload().toJSON());
    expect(() => decodeLineage(`#v=2&l=${encoded}`)).toThrow(
      /unsupported lineage fragment prefix "#v=2&l="/,
    );
    expect(() => decodeLineage(`v=1&l=${encoded}`)).toThrow(
      /unsupported lineage fragment prefix "v=1&l="/,
    );
    expect(() => decodeLineage(`#x${encoded}`)).toThrow(/unsupported lineage fragment prefix/);
  });

  test('is the zlib format at compression level 9 (header bytes 78 da), never the default level (78 9c)', () => {
    const bytes = Buffer.from(encodeLineage(payload().toJSON()), 'base64url');
    expect([bytes[0], bytes[1]]).toEqual([0x78, 0xda]);
    expect(zlib.inflateSync(bytes).toString('utf8')).toContain('"d":[');
  });

  test('the compressed text is compact, key-sorted, ASCII-only JSON', () => {
    const eAcute = String.fromCodePoint(0xe9);
    const arrow = String.fromCodePoint(0x2192);
    const backslash = '\\';
    const data: SwimlaneData = {
      topics: [],
      dashboards: [dash()],
      d: [lane({ title: `Caf${eAcute} ${arrow} Orders` })],
    };
    const text = zlib.inflateSync(Buffer.from(encodeLineage(data), 'base64url')).toString('utf8');
    expect(text.startsWith('{"d":[{"dashboard":"sales","name":"orders","steps":[')).toBe(true);
    expect(text).toContain(`"title":"Caf${backslash}u00e9 ${backslash}u2192 Orders"`);
    expect(text).toMatch(/^[\x20-\x7e]+$/);
  });

  test('the compressed text has no whitespace outside string literals and matches a hand-written, key-sorted document', () => {
    const data: SwimlaneData = {
      d: [lane()],
      dashboards: [dash()],
      topics: [{ name: 'Sales Q&A', datasets: ['orders'] }],
    };
    const text = zlib.inflateSync(Buffer.from(encodeLineage(data), 'base64url')).toString('utf8');
    expect(text.replace(/"(?:[^"\\]|\\.)*"/g, '""')).not.toMatch(/\s/);
    expect(text).toBe(
      '{"d":[{"dashboard":"sales","name":"orders","steps":[' +
        '{"label":"orders","layer":"redshift","sub":"sales"},' +
        '{"label":"orders","layer":"spice","sub":"12 cols"}],"title":"Orders"}],' +
        '"dashboards":[{"id":"sales","name":"Sales","nf":2,"sheets":["Overview","Detail"]}],' +
        '"topics":[{"datasets":["orders"],"name":"Sales Q&A"}]}',
    );
  });

  test('equal payloads encode identically whatever the key order they were built in', () => {
    const a: SwimlaneData = { d: [lane()], dashboards: [dash()], topics: [] };
    const b: SwimlaneData = {
      topics: [],
      dashboards: [{ nf: 2, sheets: ['Overview', 'Detail'], id: 'sales', name: 'Sales' }],
      d: [lane()],
    };
    expect(encodeLineage(a)).toBe(encodeLineage(b));
  });

  test('uses only base64url characters and no padding', () => {
    for (let n = 0; n < 8; n++) {
      const encoded = encodeLineage({
        d: [lane({ title: 'x'.repeat(n) })],
        dashboards: [],
        topics: [],
      });
      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });
});

describe('SwimlanePayload', () => {
  test('toJSON has exactly the three keys the viewer reads, and encode() is the prefixed fragment', () => {
    expect(Object.keys(payload().toJSON()).sort()).toEqual(['d', 'dashboards', 'topics']);
    expect(payload().encode().startsWith(FRAGMENT_PREFIX)).toBe(true);
    expect(payload().encode().slice(FRAGMENT_PREFIX.length)).toBe(
      encodeLineage(payload().toJSON()),
    );
  });

  test('dashboards and topics default to empty arrays, as the viewer requires arrays', () => {
    expect(new SwimlanePayload([lane()]).toJSON()).toEqual({
      d: [lane()],
      dashboards: [],
      topics: [],
    });
  });

  test('from() rebuilds a payload from decoded data', () => {
    expect(SwimlanePayload.from(decodeLineage(encodeLineage(payload().toJSON()))).toJSON()).toEqual(
      payload().toJSON(),
    );
  });
});

describe('the ContentUrl guard with a literal viewer URL', () => {
  const prefix = 'https://cdn.example.com/static/lineage-';
  const base = (length: number) => prefix + 'a'.repeat(length - prefix.length);
  const fragment = payload().encode();

  test('url() is the viewer URL plus the fragment', () => {
    const viewer = `${prefix}page.html`;
    expect(payload().url(viewer)).toBe(viewer + fragment);
  });

  test('a URL that fills 2048 exactly fits, with 0 remaining and tight set', () => {
    const viewer = base(CONTENT_URL_MAX - fragment.length);
    const budget = payload().budget(viewer);
    expect(budget).toMatchObject({ used: CONTENT_URL_MAX, remaining: 0, tight: true });
    expect(budget.message).toContain(`${CONTENT_URL_MAX} characters`);
    expect(budget.message).toContain('remaining 0');
    expect(payload().url(viewer)).toHaveLength(CONTENT_URL_MAX);
  });

  test('one character more is refused with the length, the maximum and remaining -1', () => {
    const viewer = base(CONTENT_URL_MAX - fragment.length + 1);
    expect(() => payload().url(viewer)).toThrow(ContentUrlTooLongError);
    expect(payload().budget(viewer).remaining).toBe(-1);
    try {
      payload().url(viewer);
    } catch (error) {
      const refused = error as ContentUrlTooLongError;
      expect(refused.length).toBe(CONTENT_URL_MAX + 1);
      expect(refused.max).toBe(CONTENT_URL_MAX);
      expect(refused.message).toContain(`${CONTENT_URL_MAX + 1} characters`);
      expect(refused.message).toContain('remaining -1');
    }
  });

  test('tight is set below the warning threshold and clear at it', () => {
    expect(
      payload().budget(base(CONTENT_URL_MAX - fragment.length - (MARGIN_WARNING_THRESHOLD - 1)))
        .tight,
    ).toBe(true);
    expect(
      payload().budget(base(CONTENT_URL_MAX - fragment.length - MARGIN_WARNING_THRESHOLD)).tight,
    ).toBe(false);
  });

  test('a viewer URL that already carries a fragment is refused', () => {
    expect(() => payload().url(`${prefix}page.html#x`)).toThrow(/already carries a fragment/);
  });

  test('a literal viewer URL must be an https URL that parses and reads back unchanged', () => {
    for (const bad of [
      '',
      'not a url',
      ' https://h/p.html',
      'https://h/p.html\n',
      'https://h/p. html',
      'http://h/p.html',
      'ftp://h/p.html',
      '/static/lineage-abc.html',
    ]) {
      expect(() => payload().budget(bad)).toThrow(/viewer URL .* is not/);
      expect(() => payload().url(bad)).toThrow(/viewer URL .* is not/);
    }
    expect(payload().url('https://h/p.html')).toBe('https://h/p.html' + payload().encode());
  });
});

describe('the ContentUrl guard with a synth-time token', () => {
  test('a bare token needs the deployed length, and is then measured with it', () => {
    expect(() => payload().url('${lineage_viewer_url}')).toThrow(
      /synth-time token whose deployed length is unknown here; pass assumedViewerUrlLength/,
    );
    const url = payload().url('${lineage_viewer_url}', { assumedViewerUrlLength: 108 });
    expect(url).toBe('${lineage_viewer_url}' + payload().encode());
    expect(payload().budget('${lineage_viewer_url}', { assumedViewerUrlLength: 108 }).used).toBe(
      108 + payload().encode().length,
    );
  });

  test('the assumed length is an integer from 1 to 2048', () => {
    for (const bad of [0, -1, 2049, 1.5, Number.NaN]) {
      expect(() => payload().budget('${t}', { assumedViewerUrlLength: bad })).toThrow(
        /must be an integer from 1 to 2048/,
      );
    }
  });

  test('a token with anything around it cannot be measured and is refused, however much room the payload leaves', () => {
    for (const mixed of ['${t}?x=1', 'x${t}', '${t}/page.html', ' ${t}', '${t}\n', '${a}${b}']) {
      expect(() => payload().url(mixed, { assumedViewerUrlLength: 108 })).toThrow(
        /mixes a synth-time token with other text/,
      );
    }
  });

  test('an assumed length given with a literal URL is ignored: the literal is measured directly', () => {
    const viewer = 'https://h.example/p.html';
    const fragment = payload().encode();
    for (const assumed of [5, 2000, 0, Number.NaN]) {
      const options = { assumedViewerUrlLength: assumed };
      expect(payload().budget(viewer, options).used).toBe(viewer.length + fragment.length);
      expect(payload().url(viewer, options)).toBe(viewer + fragment);
    }
  });

  describe('a CDK token inside literal text', () => {
    const cdkViewer = 'https://${Token[TOKEN.12]}/static/lineage-abc.html';
    const literalLength = 'https://'.length + '/static/lineage-abc.html'.length;

    test('is measured as the literal parts plus the assumed length, and the url keeps the token text verbatim', () => {
      const options = { assumedViewerUrlLength: 70 };
      const fragment = payload().encode();
      expect(payload().budget(cdkViewer, options).used).toBe(literalLength + 70 + fragment.length);
      expect(payload().url(cdkViewer, options)).toBe(cdkViewer + fragment);
    });

    test('counts the assumed length once per token', () => {
      const viewer = 'https://${Token[TOKEN.1]}.${Token[Stack.Res.Attr.34]}/p.html';
      const literal = 'https://'.length + '.'.length + '/p.html'.length;
      expect(payload().budget(viewer, { assumedViewerUrlLength: 40 }).used).toBe(
        literal + 2 * 40 + payload().encode().length,
      );
    });

    test('a token on its own is measured as the assumed length', () => {
      expect(payload().budget('${Token[TOKEN.3]}', { assumedViewerUrlLength: 70 }).used).toBe(
        70 + payload().encode().length,
      );
    });

    test('without the assumed length it is refused by name', () => {
      expect(() => payload().url(cdkViewer)).toThrow(
        /synth-time token whose deployed length is unknown here; pass assumedViewerUrlLength/,
      );
      expect(() => payload().budget(cdkViewer)).toThrow(/\$\{Token\[TOKEN\.12\]\}/);
    });

    test('the assumed length must be an integer from 1 to 2048', () => {
      for (const bad of [0, -1, 2049, 1.5, Number.NaN]) {
        expect(() => payload().budget(cdkViewer, { assumedViewerUrlLength: bad })).toThrow(
          /must be an integer from 1 to 2048/,
        );
      }
    });

    test('is refused past the limit, with the length the deployed URL would have', () => {
      const options = { assumedViewerUrlLength: CONTENT_URL_MAX - 100 };
      expect(() => payload().url(cdkViewer, options)).toThrow(ContentUrlTooLongError);
      expect(payload().budget(cdkViewer, options).remaining).toBeLessThan(0);
    });

    test('other text with ${ in it still refuses, whatever the assumed length', () => {
      for (const mixed of [
        'https://h/${x}/p.html',
        'https://${Token[TOKEN.1]}/${x}.html',
        '${Token[TOKEN.1]}${a}',
        'https://${Token[TOKEN.1}/p.html',
        'https://${Token[ ]}/p.html',
      ]) {
        expect(() => payload().url(mixed, { assumedViewerUrlLength: 70 })).toThrow(
          /mixes a synth-time token with other text/,
        );
      }
    });

    test('the literal text around a token must itself be an https URL that reads back unchanged', () => {
      const options = { assumedViewerUrlLength: 70 };
      const bad = [
        'javascript:void(0)//x/${Token[TOKEN.1]}',
        'http://${Token[TOKEN.1]}/p.html',
        'ftp://${Token[TOKEN.1]}/p.html',
        ' https://${Token[TOKEN.1]}/p.html',
        'https://${Token[TOKEN.1]}/p.html\n',
        'https://${Token[TOKEN.1]}/p .html',
        '${Token[TOKEN.1]}://h/p.html',
        '//${Token[TOKEN.1]}/p.html',
        'https://${Token[TOKEN.1]}',
      ];
      for (const input of bad) {
        expect(() => payload().budget(input, options)).toThrow(/viewer URL .* is not an https URL/);
        expect(() => payload().url(input, options)).toThrow(/viewer URL .* is not an https URL/);
        expect(() => payload().url(input, options)).toThrow(JSON.stringify(input));
      }
      for (const input of [
        'https://${Token[TOKEN.12]}/static/lineage-abc.html',
        'https://${Token[TOKEN.1]}.${Token[Stack.Res.Attr.34]}/p.html',
        'https://h/${Token[TOKEN.1]}.html',
        'https://h/p?x=${Token[TOKEN.1]}',
      ]) {
        expect(payload().url(input, options)).toBe(input + payload().encode());
      }
    });

    test('a non-https token string is refused before the length is compared', () => {
      const options = { assumedViewerUrlLength: CONTENT_URL_MAX - 100 };
      const input = 'http://${Token[TOKEN.1]}/p.html';
      expect(() => payload().url(input, options)).toThrow(/is not an https URL/);
      expect(() => payload().url(input, options)).not.toThrow(ContentUrlTooLongError);
    });

    test('a fragment in the viewer URL is refused', () => {
      expect(() => payload().url(`${cdkViewer}#x`, { assumedViewerUrlLength: 70 })).toThrow(
        /already carries a fragment/,
      );
    });
  });

  test('control: a bare token of each allowed shape is accepted', () => {
    for (const token of ['${a}', '${_x}', '${lineage_viewer_url}', '${A9_b}']) {
      expect(payload().url(token, { assumedViewerUrlLength: 108 })).toContain(FRAGMENT_PREFIX);
    }
  });
});
