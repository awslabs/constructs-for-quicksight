// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { ManifestDataSetBinding } from '@cfq/core';
import { refuse } from './errors';

/** An own data property, so a key such as `__proto__` is a key and not the prototype. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * The enclosing entry's `ManifestEntry.datasets`: identifier -> `{ resourceId }` or
 * `{ dataSetArn }`, exactly one set.
 */
export type DatasetBindings = { readonly [identifier: string]: ManifestDataSetBinding };

export interface Identity {
  readonly account: string;
  readonly region: string;
  /** The ARN partition the credentials belong to (`aws`, `aws-cn`, `aws-us-gov`); never hard-coded. */
  readonly partition: string;
}

/** Matches `{{anything-without-braces}}`, including misspellings, so they can be refused. */
export const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;

const CFQ_PLACEHOLDER_OPENING = '${cfq:';

/**
 * `text` with every `${cfq:<body>}` placeholder replaced by `replace(whole, body)`, in order:
 * the matches of /\$\{cfq:([^}]*)\}/g, found by one scan. It covers the
 * `${cfq:dataset:<identifier>}` placeholder and any other `${cfq:...}`, so an unknown kind can
 * be refused. A placeholder ends at the first `}` after its opening, so each lookup starts
 * where the last match ended, and an opening with no `}` after it ends the scan, since no later
 * opening has one either.
 */
export function replaceCfqPlaceholders(
  text: string,
  replace: (whole: string, body: string) => string,
): string {
  let out = '';
  let copied = 0;
  let start = text.indexOf(CFQ_PLACEHOLDER_OPENING);
  while (start !== -1) {
    const close = text.indexOf('}', start + CFQ_PLACEHOLDER_OPENING.length);
    if (close === -1) {
      break;
    }
    out +=
      text.slice(copied, start) +
      replace(
        text.slice(start, close + 1),
        text.slice(start + CFQ_PLACEHOLDER_OPENING.length, close),
      );
    copied = close + 1;
    start = text.indexOf(CFQ_PLACEHOLDER_OPENING, copied);
  }
  return out + text.slice(copied);
}

/** The only `{{name}}` placeholders; every other name is refused, a CloudFormation `{{resolve:...}}` included. */
const KNOWN: Record<string, (id: Identity) => string> = {
  account: (id) => id.account,
  region: (id) => id.region,
  partition: (id) => id.partition,
};

/** The `<partition>` field of `arn:<partition>:...`, or undefined when the string is not an ARN. */
export function partitionOf(arn: string): string | undefined {
  const m = /^arn:([^:]+):/.exec(arn);
  return m ? m[1] : undefined;
}

export function resolvePlaceholders<T>(
  value: T,
  identity: Identity,
  where: string,
  datasets: DatasetBindings = {},
): T {
  return walk(value, identity, where, datasets, '') as T;
}

/**
 * Refuses a binding that sets both of `resourceId` and `dataSetArn`, or neither. `prefix` opens the sentence and ends in
 * the separator the caller wants (`<file>: ` for a placeholder, `manifest.json: <construct path> ` for the map itself), so
 * the same text serves the placeholder that reads the binding and the plan stage that checks every entry.
 */
export function checkBindingShape(
  identifier: string,
  binding: ManifestDataSetBinding,
  prefix: string,
): void {
  const hasId = binding.resourceId !== undefined;
  const hasArn = binding.dataSetArn !== undefined;
  if (hasId === hasArn) {
    refuse(`${prefix}datasets["${identifier}"] must set exactly one of resourceId and dataSetArn`);
  }
}

/**
 * Refuses a `dataSetArn` binding that is not a QuickSight dataset ARN in the partition, region and account of the
 * identity the plan runs under: a body that names a dataset elsewhere is refused by the service at apply, after the
 * steps before it have changed AWS. The `{{account}}`, `{{region}}` and `{{partition}}` placeholders the manifest
 * may carry in the ARN are filled first, as they are everywhere else.
 */
export function checkBindingArn(
  identifier: string,
  dataSetArn: string,
  identity: Identity,
  prefix: string,
): void {
  const arn = resolvePlaceholders(dataSetArn, identity, prefix.trimEnd());
  const named = `${prefix}datasets["${identifier}"].dataSetArn "${arn}"`;
  const m = /^arn:([^:]*):quicksight:([^:]*):([^:]*):dataset\/.+$/.exec(arn);
  if (!m) {
    refuse(
      `${named} is not a QuickSight dataset ARN (arn:<partition>:quicksight:<region>:<account>:dataset/<id>)`,
    );
  }
  const [, partition, region, account] = m;
  if (partition !== identity.partition) {
    refuse(
      `${named} names partition ${partition}; the credentials partition is ${identity.partition}`,
    );
  }
  if (region !== identity.region) {
    refuse(`${named} names region ${region}; the plan region is ${identity.region}`);
  }
  if (account !== identity.account) {
    refuse(`${named} names account ${account}; the credentials account is ${identity.account}`);
  }
}

/** The arn a `${cfq:dataset:<identifier>}` placeholder resolves to through the entry's map, or a refusal naming the file and path. */
function bindDataset(
  identifier: string,
  whole: string,
  identity: Identity,
  where: string,
  datasets: DatasetBindings,
  at: string,
): string {
  const binding = Object.hasOwn(datasets, identifier) ? datasets[identifier] : undefined;
  if (!binding) {
    refuse(
      `${where}: unresolved dataset placeholder ${whole} at ${at || '(root)'}: no declaration "${identifier}" in the entry's datasets map`,
    );
  }
  checkBindingShape(identifier, binding, `${where}: `);
  // The manifest keeps the ARN as the app wrote it, `{{account}}` and the like included, so it is filled here too.
  if (binding.dataSetArn !== undefined) {
    return resolvePlaceholders(binding.dataSetArn, identity, where);
  }
  return `arn:${identity.partition}:quicksight:${identity.region}:${identity.account}:dataset/${binding.resourceId}`;
}

function walk(
  value: unknown,
  identity: Identity,
  where: string,
  datasets: DatasetBindings,
  at: string,
): unknown {
  if (typeof value === 'string') {
    const resolved = value.replace(PLACEHOLDER_RE, (whole, name: string) => {
      const fn = Object.hasOwn(KNOWN, name) ? KNOWN[name] : undefined;
      if (!fn) refuse(`${where}: unknown placeholder ${whole} at ${at || '(root)'}`);
      return fn(identity);
    });
    return replaceCfqPlaceholders(resolved, (whole, body) => {
      const m = /^dataset:(.+)$/.exec(body);
      if (!m) refuse(`${where}: unknown placeholder ${whole} at ${at || '(root)'}`);
      return bindDataset(m[1], whole, identity, where, datasets, at);
    });
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => walk(v, identity, where, datasets, `${at}[${i}]`));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      define(out, k, walk(v, identity, where, datasets, at ? `${at}.${k}` : k));
    }
    return out;
  }
  return value;
}
