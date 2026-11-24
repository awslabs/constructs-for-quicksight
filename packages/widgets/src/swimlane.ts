// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as zlib from 'node:zlib';
import { CONTENT_URL_MAX, MARGIN_WARNING_THRESHOLD } from './constants';
import { asciiJson } from './json';

/**
 * The dataset lineage a dashboard's overview sheet shows, carried inside the viewer page's URL
 * fragment. A browser never sends the fragment to the server, so the public static-assets host
 * never sees it, and the page draws it with no fetch and no click (it reads only location.hash).
 * The three keys are exactly what the page's payload check requires.
 * The page also draws at most 256 lanes, 64 steps per lane, 4,096 steps in all, 64 dashboards, 256
 * topics and 256 datasets per topic, and refuses an inflated payload over 256 KiB; a larger payload
 * is shown as not a lineage payload.
 */
export interface LaneStep {
  /**
   * The viewer's fill key: "redshift" (source tables; lineagePayload writes it for a graph step
   * whose layer is "source"), "dataprep" or "spice"; any other string is drawn in gray.
   */
  readonly layer: string;
  readonly label: string;
  readonly sub: string;
}

export interface Lane {
  readonly name: string;
  readonly title: string;
  readonly steps: LaneStep[];
  /** The id of the dashboard box this lane connects to; "" for none. */
  readonly dashboard: string;
  /** Filter count, present only when the dataset has filters. */
  readonly flt?: number;
}

export interface DashboardBox {
  readonly name: string;
  readonly id: string;
  readonly sheets: string[];
  /** Number of calculated fields; the formulas themselves never travel in the URL. */
  readonly nf: number;
}

export interface TopicBox {
  readonly name: string;
  readonly datasets: string[];
}

export interface SwimlaneData {
  readonly d: Lane[];
  readonly dashboards: DashboardBox[];
  readonly topics: TopicBox[];
}

/** The fragment the viewer parses: version 1, then the encoded payload under `l`. */
export const FRAGMENT_PREFIX = '#v=1&l=';

/** A whole viewer URL that is one bare placeholder, `${lineage_viewer_url}`. */
const TOKEN_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/** A CDK token inside a string, `${Token[TOKEN.12]}` or `${Token[Stack.Res.Attr.34]}`: unresolved until deploy. */
const CDK_TOKEN_RE = /\$\{Token\[[^\]\s${}]+\]\}/g;

/**
 * Compact key-sorted ASCII JSON, zlib level 9, base64url without padding. The viewer inflates it
 * with pako.inflate(bytes, {to: "string"}), which reads the zlib format. Sorted keys make two equal
 * payloads one URL whatever order they were built in, so a key reordering is never a dashboard
 * diff; ASCII before compression makes the inflated text decode the same under any text decoder.
 */
export function encodeLineage(data: SwimlaneData): string {
  const text = asciiJson(data, true);
  return zlib.deflateSync(Buffer.from(text, 'utf8'), { level: 9 }).toString('base64url');
}

/**
 * The inverse of SwimlanePayload.encode(), for tests and tools; the page does its own decoding.
 * It takes the whole fragment (`#v=1&l=<encoded>`) or the bare string encodeLineage returns, and
 * refuses a fragment whose prefix is anything else, because the payload after it is then not the
 * version-1 encoding this function reads.
 */
export function decodeLineage(encoded: string): SwimlaneData {
  let body = encoded;
  if (body.startsWith(FRAGMENT_PREFIX)) {
    body = body.slice(FRAGMENT_PREFIX.length);
  } else if (body.startsWith('#') || body.startsWith('v=')) {
    const end = body.indexOf('l=');
    const prefix = end === -1 ? body.slice(0, 8) : body.slice(0, end + 2);
    throw new Error(
      `unsupported lineage fragment prefix ${JSON.stringify(prefix)}; this reads ${JSON.stringify(FRAGMENT_PREFIX)} or a bare encoded string`,
    );
  }
  return JSON.parse(
    zlib.inflateSync(Buffer.from(body, 'base64url')).toString('utf8'),
  ) as SwimlaneData;
}

export interface UrlOptions {
  /**
   * The length a synth-time token in the viewer URL expands to at deploy, counted once per token
   * (the viewer URL's literal text is counted as it is). `viewerUrl` is a token when it is a bare
   * `${identifier}` such as `${lineage_viewer_url}`, or a CDK token string such as
   * `https://${Token[TOKEN.12]}/static/lineage-abc.html` (a default distribution domain, unknown
   * until deploy). The text around the token is checked as a literal URL (https, no whitespace, a
   * path after the host); the token itself may stand in for the host or a path segment. The CDK
   * adapter knows its own layout and passes it; without it a token base is
   * refused, because the token's own characters are not what the dashboard will carry. A literal
   * `viewerUrl` is measured directly and this option is ignored, so a caller that forwards it
   * unconditionally is not refused.
   */
  readonly assumedViewerUrlLength?: number;
}

export interface UrlBudget {
  /** The deployed URL's length. */
  readonly used: number;
  /** CONTENT_URL_MAX minus used; negative means the service would reject the URL. */
  readonly remaining: number;
  /** remaining is 0 or more but below MARGIN_WARNING_THRESHOLD: fits today, little room for growth. */
  readonly tight: boolean;
  readonly message: string;
}

export class ContentUrlTooLongError extends Error {
  /** The deployed URL's length. */
  readonly length: number;
  /** CONTENT_URL_MAX. */
  readonly max: number;
  constructor(budget: UrlBudget) {
    super(budget.message);
    this.name = 'ContentUrlTooLongError';
    this.length = budget.used;
    this.max = CONTENT_URL_MAX;
  }
}

export class SwimlanePayload {
  constructor(
    readonly lanes: Lane[],
    readonly dashboards: DashboardBox[] = [],
    readonly topics: TopicBox[] = [],
  ) {}

  static from(data: SwimlaneData): SwimlanePayload {
    return new SwimlanePayload(data.d, data.dashboards, data.topics);
  }

  toJSON(): SwimlaneData {
    return { d: this.lanes, dashboards: this.dashboards, topics: this.topics };
  }

  /** The whole fragment, `#v=1&l=<encoded>`. */
  encode(): string {
    return FRAGMENT_PREFIX + encodeLineage(this.toJSON());
  }

  budget(viewerUrl: string, options: UrlOptions = {}): UrlBudget {
    const base = viewerUrlLength(viewerUrl, options);
    const fragment = this.encode();
    const used = base + fragment.length;
    const remaining = CONTENT_URL_MAX - used;
    return {
      used,
      remaining,
      tight: remaining >= 0 && remaining < MARGIN_WARNING_THRESHOLD,
      message: `lineage ContentUrl is ${used} characters (viewer URL ${base}, fragment ${fragment.length}; limit ${CONTENT_URL_MAX}, remaining ${remaining})`,
    };
  }

  /** `viewerUrl` plus the fragment; throws ContentUrlTooLongError when the deployed URL would exceed CONTENT_URL_MAX. */
  url(viewerUrl: string, options: UrlOptions = {}): string {
    const budget = this.budget(viewerUrl, options);
    if (budget.remaining < 0) throw new ContentUrlTooLongError(budget);
    return viewerUrl + this.encode();
  }
}

function viewerUrlLength(viewerUrl: string, options: UrlOptions): number {
  if (viewerUrl.includes('#')) {
    throw new Error(
      `viewer URL ${JSON.stringify(viewerUrl)} already carries a fragment; the lineage fragment cannot be appended to it`,
    );
  }
  if (TOKEN_RE.test(viewerUrl)) return tokenLength(viewerUrl, options);
  const literal = viewerUrl.replace(CDK_TOKEN_RE, '');
  if (literal.includes('${')) {
    throw new Error(
      `viewer URL ${JSON.stringify(viewerUrl)} mixes a synth-time token with other text; the token's length is unknown, so the limit cannot be measured. Pass the bare token or a CDK token string (https://\${Token[...]}/page.html) with assumedViewerUrlLength, or a literal URL`,
    );
  }
  const tokens = viewerUrl.match(CDK_TOKEN_RE)?.length ?? 0;
  if (tokens > 0) {
    const perToken = tokenLength(viewerUrl, options);
    // A string made only of tokens (a CfnParameter value) has no literal text to check. Otherwise the
    // text around the tokens must be an https URL; the placeholder is lowercase letters only, so URL
    // parsing leaves it unchanged and the comparison stays exact.
    if (literal !== '') {
      assertLiteralUrl(viewerUrl.replace(CDK_TOKEN_RE, 'tokenplaceholder'), viewerUrl);
    }
    return literal.length + tokens * perToken;
  }
  assertLiteralUrl(viewerUrl);
  return viewerUrl.length;
}

/** The length one synth-time token expands to: the caller's assumed length, required and range-checked. */
function tokenLength(viewerUrl: string, options: UrlOptions): number {
  const assumed = options.assumedViewerUrlLength;
  if (assumed === undefined) {
    throw new Error(
      `viewer URL ${viewerUrl} is a synth-time token whose deployed length is unknown here; pass assumedViewerUrlLength (the length each token expands to at deploy) so the ${CONTENT_URL_MAX}-character limit is measured against the URL the dashboard will carry`,
    );
  }
  if (!Number.isInteger(assumed) || assumed < 1 || assumed > CONTENT_URL_MAX) {
    throw new Error(
      `assumedViewerUrlLength ${assumed} must be an integer from 1 to ${CONTENT_URL_MAX}`,
    );
  }
  return assumed;
}

/**
 * A literal viewer URL is measured as written, so it must be the URL the dashboard will carry: https,
 * parseable, unchanged by parsing. `parseable` is the text that is parsed; `shown` is the caller's
 * original string (with its tokens) that the refusal names.
 */
function assertLiteralUrl(parseable: string, shown: string = parseable): void {
  let href: string | undefined;
  try {
    const parsed = new URL(parseable);
    href = parsed.protocol === 'https:' ? parsed.href : undefined;
  } catch {
    href = undefined;
  }
  if (href !== parseable) {
    throw new Error(
      `viewer URL ${JSON.stringify(shown)} is not an https URL that reads back unchanged after parsing (no whitespace, no fragment, a path after the host, the text around a CDK token included); a URL the service would read differently cannot be measured`,
    );
  }
}
