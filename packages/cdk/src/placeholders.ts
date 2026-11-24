// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- jsii map of any */
// The placeholder literals and the default console URL pattern are statics of CdkConstants (src/constants.ts).

const SUBSTITUTED_KEYS = new Set(['ContentUrl', 'Content']);
/** The shape of a placeholder name: what may stand between `${` and `}`. */
const NAME_SHAPE = '[a-z][a-z0-9_]*';
const PLACEHOLDER_KEY = new RegExp(`^${NAME_SHAPE}$`);
/** One `${name}` spelling; applied only to the two substituted keys, where QuickSight's own syntax is `<<$name>>`. */
const PLACEHOLDER = new RegExp(`\\$\\{(${NAME_SHAPE})\\}`, 'g');
/** The four names the adapter fills itself; a caller's value may name them (they are expanded once, in the value). */
const RESERVED_NAMES = new Set([
  'katex_widget_url',
  'lineage_viewer_url',
  'formulas_base_url',
  'dashboard_self_url',
]);

/** `${name}` or `name` to `name`; undefined when the key is neither shape. */
function nameOf(key: string): string | undefined {
  const bare = key.startsWith('${') && key.endsWith('}') ? key.slice(2, -1) : key;
  return PLACEHOLDER_KEY.test(bare) ? bare : undefined;
}

/** Replace each `${name}` found in `text` with `values[name]` in one scan: a replacement is never scanned again. */
function replaceOnce(text: string, values: Map<string, string>): string {
  return text.replace(PLACEHOLDER, (match, name: string) => values.get(name) ?? match);
}

/**
 * Placeholder substitution over a dashboard's CloudFormation properties. Statics on a class rather than
 * module-level functions: jsii exports only classes, interfaces and enums, so this is how the helpers
 * reach the Python, Java, .NET and Go targets (the module-private helpers above are not exported).
 */
export class Placeholders {
  /**
   * Refuse a placeholder key that is not a placeholder name. A key is `${name}` or `name`, where `name` matches
   * `^[a-z][a-z0-9_]*$`; anything else (a space, a brace inside, an upper-case letter) would never match a
   * placeholder in a definition and is refused by name instead of being ignored.
   */
  private static assertKeys(values: { [name: string]: string }): void {
    for (const key of Object.keys(values)) {
      if (nameOf(key) === undefined) {
        throw new Error(
          `placeholder key ${JSON.stringify(key)} must match ^[a-z][a-z0-9_]*$ (written bare or as \${name})`,
        );
      }
    }
  }

  /**
   * Return a copy of `properties` with every placeholder in `values` replaced inside string values
   * under `ContentUrl` and `Content` keys, in one pass: a replacement is never scanned for further
   * placeholders, so a value that spells another placeholder stays as that text. The four reserved names are
   * the one exception, and only inside the other values: a value may name them, and they are expanded once
   * there. Other strings (calculated-field expressions among them) are left as they are, so a QuickSight
   * parameter reference is never rewritten.
   */
  public static substitute(
    properties: { [key: string]: any },
    values: { [name: string]: string },
  ): { [key: string]: any } {
    Placeholders.assertKeys(values);
    const raw = new Map<string, string>();
    for (const [key, value] of Object.entries(values)) raw.set(nameOf(key) as string, value);
    const reserved = new Map([...raw].filter(([name]) => RESERVED_NAMES.has(name)));
    const resolved = new Map<string, string>();
    for (const [name, value] of raw) {
      resolved.set(name, RESERVED_NAMES.has(name) ? value : replaceOnce(value, reserved));
    }
    const walk = (node: any, key?: string): any => {
      if (typeof node === 'string') {
        return key !== undefined && SUBSTITUTED_KEYS.has(key) ? replaceOnce(node, resolved) : node;
      }
      if (Array.isArray(node)) return node.map((n) => walk(n, key));
      if (node && typeof node === 'object') {
        return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v, k)]));
      }
      return node;
    };
    return walk(properties);
  }

  /**
   * `<json path>: <placeholder>` for every string anywhere in `properties` that still holds one of `names`
   * (each written `${name}` or bare `name`; a bare name is looked for as `${name}`),
   * plus every `${name}` of the placeholder shape left inside a `ContentUrl` or `Content` value. Strings under
   * other keys are checked against `names` only, and a spelling that is not the placeholder shape (CloudFormation's
   * `${AWS::Region}`, a capitalized `${Region}` parameter reference) is never reported.
   */
  public static findRemaining(properties: { [key: string]: any }, names: string[]): string[] {
    const found: string[] = [];
    // a bare `name` is probed as `${name}`: a bare substring would match ordinary text such as "logo"
    const probes = names.map((n) => {
      const bare = nameOf(n);
      return bare === undefined ? n : `\${${bare}}`;
    });
    const walk = (node: any, path: string, key?: string): void => {
      if (typeof node === 'string') {
        const hits = new Set<string>();
        for (const probe of probes) if (node.includes(probe)) hits.add(probe);
        if (key !== undefined && SUBSTITUTED_KEYS.has(key)) {
          for (const m of node.matchAll(PLACEHOLDER)) hits.add(m[0]);
        }
        for (const hit of hits) found.push(`${path}: ${hit}`);
      } else if (Array.isArray(node)) {
        node.forEach((n, i) => walk(n, `${path}[${i}]`, key));
      } else if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k, k);
      }
    };
    walk(properties, '');
    return found;
  }

  private constructor() {}
}
