// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** Placeholder the CDK and CLI adapters replace when the app was built without an account. */
export const ACCOUNT_TOKEN = '{{account}}';
/** Placeholder the adapters replace when the app was built without a region. */
export const REGION_TOKEN = '{{region}}';

/** What a QuickSightApp was built with; `awsAccountId` and `region` are absent when the app has none. */
export interface AppIdentity {
  readonly awsAccountId?: string;
  readonly region?: string;
  readonly partition: string;
}

/** An identity every member of which is a string: the real value, or the token the adapters replace. */
export interface ResolvedIdentity {
  readonly partition: string;
  readonly region: string;
  readonly account: string;
}

export function resolveIdentity(identity: AppIdentity): ResolvedIdentity {
  return {
    partition: identity.partition,
    region: identity.region ?? REGION_TOKEN,
    account: identity.awsAccountId ?? ACCOUNT_TOKEN,
  };
}

/**
 * True when `value` carries the `{{account}}` or `{{region}}` text an app with no identity writes into an arn. Any other `{{`
 * text, a CloudFormation dynamic reference such as `{{resolve:ssm:/path}}`, is not one: it cannot be compared with anything and
 * is left alone by every caller.
 */
export function hasIdentityPlaceholder(value: string): boolean {
  return /\{\{(account|region)\}\}/.test(value);
}

/**
 * False when the region slot or the account slot holds a literal in both arns and the two differ. A slot that still holds a
 * placeholder or a token on either side is not known to differ, so under no identity the data set id alone decides, and under a
 * partial identity the member the identity knows (already filled into both arns) is compared like any other literal.
 */
export function knownFieldsAgree(a: string, b: string): boolean {
  const left = arnFields(a);
  const right = arnFields(b);
  if (left === undefined || right === undefined) {
    return true;
  }
  const differs = (x: string, y: string): boolean => !unresolved(x) && !unresolved(y) && x !== y;
  return !differs(left[1], right[1]) && !differs(left[2], right[2]);
}

/** True when an arn slot still holds a placeholder, a dynamic reference or a token: its value is not known yet. */
function unresolved(slot: string): boolean {
  return slot.includes('{{') || slot.includes('${');
}

/**
 * The fields of an arn split on `:`, where a `{{...}}` placeholder, dynamic reference or `${...}` token is one piece (a
 * dynamic reference such as `{{resolve:ssm:/acct}}` holds colons of its own). The arn's own resource part, which may hold
 * colons, is returned as the last field. Undefined when the text is not `arn:<partition>:quicksight:<region>:<account>:<rest>`.
 */
function arnFields(arn: string): [string, string, string, string] | undefined {
  const opaque = /\{\{[^}]*\}\}|\$\{[^}]*\}/g;
  const masked = arn.replace(opaque, (m) => m.replace(/:/g, '\u0001'));
  const parts = masked.split(':');
  if (parts.length < 6 || parts[0] !== 'arn' || parts[2] !== 'quicksight') {
    return undefined;
  }
  const unmask = (s: string): string => s.replace(/\u0001/g, ':');
  return [
    unmask(parts[1]!),
    unmask(parts[3]!),
    unmask(parts[4]!),
    unmask(parts.slice(5).join(':')),
  ];
}

/**
 * True when two different QuickSight arns may name one principal: the partition, region and account slots agree wherever both
 * are literals (a slot that holds a placeholder, a dynamic reference or a token is not known to differ), at least one slot of
 * the two arns is not yet resolved (so the strings differ only because one side is not resolved), and the resource part after
 * the account slot is equal. Two equal strings are one principal, not a pair that "may" be one, and are false here.
 */
export function mayNameSamePrincipal(a: string, b: string): boolean {
  if (a === b) {
    return false;
  }
  const left = arnFields(a);
  const right = arnFields(b);
  if (left === undefined || right === undefined) {
    return false;
  }
  let anyUnresolved = false;
  for (let i = 0; i < 3; i += 1) {
    const x = left[i]!;
    const y = right[i]!;
    if (unresolved(x) || unresolved(y)) {
      anyUnresolved = true;
    } else if (x !== y) {
      return false;
    }
  }
  return anyUnresolved && left[3] === right[3];
}

/**
 * The `<id>` of an arn that ends in `:<kind>/<id>`, or undefined when it does not. Anchored at both ends: the `kind` segment
 * follows a colon, the id runs to the end of the string and holds no `/`, `:`, `{`, `}` or `$`, so an id that is itself a token
 * (`${Token[...]}`) or a dynamic reference gives undefined instead of a fragment of it. `kind` is a fixed segment name written in
 * code (`datasource`, `dataset`), never user text.
 */
export function trailingResourceId(arn: string, kind: string): string | undefined {
  return new RegExp(`:${kind}/([^/:{}$]+)$`).exec(arn)?.[1];
}

/**
 * The one source pair for the two unresolved shapes: a CDK token (`${Token[...]}`) and a CloudFormation dynamic reference
 * (`{{resolve:...}}`). Regular expression text, so each caller builds the strip, whole-match or slot form it needs. Internal:
 * this file is not re-exported from the package.
 */
export const TOKEN = '\\$\\{Token\\[[^\\]]+\\]\\}';
export const DYNAMIC_REFERENCE = '\\{\\{resolve:[^{}]+\\}\\}';
const WHOLE_TOKEN = new RegExp(`^${TOKEN}$`);
const WHOLE_DYNAMIC_REFERENCE = new RegExp(`^${DYNAMIC_REFERENCE}$`);

/** True for one whole CDK token (`${Token[...]}`); a string that merely holds one is not. */
export function isWholeToken(value: string): boolean {
  return WHOLE_TOKEN.test(value);
}

/**
 * True for one whole CDK token (`${Token[...]}`) or one whole CloudFormation dynamic reference (`{{resolve:...}}`): nothing is
 * known about the value yet, so every caller passes it on untouched. A string that merely holds one is not.
 */
export function isWholeOpaque(value: string): boolean {
  return isWholeToken(value) || WHOLE_DYNAMIC_REFERENCE.test(value);
}

/** What `judgeArnOfKind` says of a value: nothing is known yet (`opaque`), it is an arn of the kind (`ok`), or it is not (`bad`). */
export type ArnVerdict = 'opaque' | 'ok' | 'bad';

/**
 * The one rule for a value that stands for a QuickSight arn of one `kind` (`analysis`, `datasource`; a fixed segment name written
 * in code) but may carry the app's `{{account}}` / `{{region}}` placeholders, a CDK token or a dynamic reference. A value that is
 * one whole token or one whole dynamic reference is `opaque` and passes untouched. Every other value, plain or not, must be
 * `arn:<partition>:quicksight:<region>:<account>:<kind>/<id>` or it is `bad`. A slot holds a literal, the app's matching
 * identity placeholder (region and account), a CDK token or a whole dynamic reference (`{{resolve:...}}`); the id is one or
 * more literal characters, tokens and dynamic references side by side, so a token beside literal text (the shape a
 * `CfnParameter` prefix produces) is accepted. A plain value is judged by this shape and never by its tail alone: another
 * service's arn that merely ends in the same segment, a URL, and a stray brace text are refused. With `belowId`, the id may be
 * followed by a path below the resource, one or more `/<segment>` each written like the id (`dashboard/<id>/version/<n>`,
 * `dataset/<id>/ingestion/<id>`). The caller applies any stricter pattern of its own on top.
 */
export function judgeArnOfKind(value: string, kind: string, belowId = false): ArnVerdict {
  if (isWholeOpaque(value)) {
    return 'opaque';
  }
  const slot = (literal: string, placeholder?: string): string =>
    `(?:${literal}${placeholder === undefined ? '' : `|${placeholder}`}|${TOKEN}|${DYNAMIC_REFERENCE})`;
  const segment = `(?:[^/:{}$]|${TOKEN}|${DYNAMIC_REFERENCE})+`;
  const below = belowId ? `(?:/${segment})*` : '';
  const shape = new RegExp(
    `^arn:${slot('[\\w-]+')}:quicksight:${slot('[\\w-]+', '\\{\\{region\\}\\}')}:` +
      `${slot('\\d+', '\\{\\{account\\}\\}')}:${kind}/${segment}${below}$`,
  );
  return shape.test(value) ? 'ok' : 'bad';
}

/**
 * `arn:<partition>:quicksight:<region>:<account>:<kind>/<id>`. `kind` is the
 * ARN segment the service uses: `datasource`, `dataset`, `analysis`,
 * `dashboard`, `theme`, `topic`, `folder`, `space`, `namespace`, `user`, `group`.
 */
export function resourceArn(identity: ResolvedIdentity, kind: string, id: string): string {
  if (!id) {
    throw new Error('resourceArn: id must not be empty');
  }
  return `arn:${identity.partition}:quicksight:${identity.region}:${identity.account}:${kind}/${id}`;
}

/**
 * The `DataSetIdentifierDeclaration.dataSetArn` a builder or an importer writes before a construct
 * knows the real ARN: `${cfq:dataset:<identifier>}`. Not ARN-shaped, so the service, a reader or a
 * grep cannot mistake it for one. The identifier is the DataSetDeclaration.identifier, user-chosen
 * (default the DataSet construct's id), never the DataSet's resourceId; every resolver binds it
 * through the enclosing resource's declarations, written into its ManifestEntry.datasets map. Three
 * resolvers replace it, in this precedence: the synth step, only when the app's identity has both
 * account and region; then the CDK adapter with stack tokens, finding the DataSet adapter by the
 * map's resourceId; then `cfq plan` through the same map with its resolved account and region. Rule
 * CFQ-DATASET-004 flags only one whose identifier no declaration of its resource binds, which none
 * of the three can fill.
 */
export const DATASET_PLACEHOLDER_PREFIX = '${cfq:dataset:';

export function datasetPlaceholder(identifier: string): string {
  if (!identifier) {
    throw new Error('datasetPlaceholder: identifier must not be empty');
  }
  return `${DATASET_PLACEHOLDER_PREFIX}${identifier}}`;
}

/**
 * The match rule for an arn that may name an in-app DataSet, implemented here once and called by
 * every site (the Dashboard and Analysis construction-time check, the synth-time pass over every member that
 * names a DataSet by arn): the trailing `dataset/<id>` (the id of a QuickSight arn that ends in `:dataset/<id>`, by `trailingResourceId`) is returned for
 * the caller to compare with the DataSet resourceIds it knows, EXCEPT that under a complete identity (both
 * `awsAccountId` and `region` set) an arn whose region field or account field is not the app's literal names a
 * dataset elsewhere, which is external and used as given, so undefined is returned. A field that holds a token or a
 * dynamic reference is not the app's literal either: it cannot be shown to equal it, so the arn is used as given, where
 * the Topic comparison of two arns calls such a field "not known to differ" and lets the id decide; both readings keep a
 * reference from ever naming an in-app resource by accident. With either identity
 * member unset the app cannot know which account the arn would land in, so the trailing id alone decides. An
 * arn is `arn:<partition>:<service>:<region>:<account>:<resource>`, so the fields are the fourth and fifth of
 * a colon split (a dataset id holds no colon). A bare dataSetId has neither field and never comes here.
 */
export function inAppDataSetId(arn: string, identity: AppIdentity): string | undefined {
  return inAppResourceId(arn, 'dataset', identity);
}

/**
 * The same match rule for any resource kind: the trailing id of a QuickSight arn that ends in `:<kind>/<id>`, or undefined
 * when the arn is not one, is another service's, or (under a complete identity) names another region or account.
 */
export function inAppResourceId(
  arn: string,
  kind: string,
  identity: AppIdentity,
): string | undefined {
  return inAppIdOf(arn, trailingResourceId(arn, kind), identity);
}

/**
 * The `<id>` of an arn that names `<kind>/<id>` or something below it, `:<kind>/<id>/<path>`: `dashboard/<id>/version/2` is a
 * version of the dashboard `<id>` and `dataset/<id>/ingestion/<n>` an ingestion of the data set. Anchored like
 * `trailingResourceId`: the id is one segment holding no `:`, `{`, `}` or `$`, and the path below it holds no `:`, so an arn whose
 * path carries a dynamic reference (which holds colons) gives undefined, as it cannot be read. `kind` is a fixed segment name
 * written in code, never user text.
 */
export function resourceIdWithSubPath(arn: string, kind: string): string | undefined {
  return new RegExp(`:${kind}/([^/:{}$]+)(?:/[^:]*)?$`).exec(arn)?.[1];
}

/**
 * `inAppResourceId` for an arn that may continue below the resource (`resourceIdWithSubPath`): it names the resource it sits
 * under, so a hand-written one carries the hazard of the resource's own arn, an edge nothing adds. The account and region rule is
 * the same one.
 */
export function inAppResourceOrSubPathId(
  arn: string,
  kind: string,
  identity: AppIdentity,
): string | undefined {
  return inAppIdOf(arn, resourceIdWithSubPath(arn, kind), identity);
}

/** The start of a QuickSight arn in any partition: only such an arn can name a QuickSight resource, in the app or out of it. */
const QUICKSIGHT_ARN = /^arn:[^:]+:quicksight:/;

/**
 * The first of `kinds` (fixed segment names written in code, never user text) that a QuickSight arn names, by the segment the arn
 * ends in, `:<kind>/<id>` with or without a path below the id (`resourceIdWithSubPath`), or undefined for another service's arn and
 * for a QuickSight arn of any other kind. The account and region are not read: it says what the arn is a reference to, where
 * `inAppResourceOrSubPathId` says whether that is a resource of the app.
 */
export function resourceKindOfArn(arn: string, kinds: readonly string[]): string | undefined {
  if (!QUICKSIGHT_ARN.test(arn)) {
    return undefined;
  }
  return kinds.find((kind) => resourceIdWithSubPath(arn, kind) !== undefined);
}

/** The one rule both matchers end in: `id` stands for the arn only when the arn is a QuickSight arn of the app's account and region. */
function inAppIdOf(arn: string, id: string | undefined, identity: AppIdentity): string | undefined {
  // Only a QuickSight arn can name an in-app resource (a folder named `dataset` or another service's arn that ends in
  // `dataset/<id>` does not), and the id is the one trailing-id rule's: anchored, one segment, and never a fragment of a token.
  if (!QUICKSIGHT_ARN.test(arn) || id === undefined) {
    return undefined;
  }
  if (identity.awsAccountId !== undefined && identity.region !== undefined) {
    const fields = arn.split(':');
    if (fields[3] !== identity.region || fields[4] !== identity.awsAccountId) {
      return undefined;
    }
  }
  return id;
}
