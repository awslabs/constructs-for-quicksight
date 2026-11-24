// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- jsii map of any */
import { Annotations, CfnResource, Stack, Token } from 'aws-cdk-lib';
import { CfnDashboard, type CfnDashboardProps } from 'aws-cdk-lib/aws-quicksight';
import { Construct } from 'constructs';
import { Dashboard, FormulaPayloadBody, QuickSightApp, ResourceType } from '@cfq/core';
import { CONTENT_URL_MAX, lineagePayload, MARGIN_WARNING_THRESHOLD, UrlBudget } from '@cfq/widgets';
import { QuickSightResourceAdapter } from './adapter-base';
import { CdkConstants } from './constants';
import { Placeholders } from './placeholders';
import { rawPropertiesClass } from './raw-properties';
import { StaticAssets } from './static-assets';

const RawDashboard = rawPropertiesClass(CfnDashboard);

/** What the adapter needs to build the swimlane URL for `${lineage_viewer_url}`. */
export interface LineageUrlProps {
  /** The formula payload body core built for this dashboard, `FamilyDashboardOutput.formulaPayload`; its `d` entries are the swimlane's. It carries exactly one dashboard, whose id the swimlane is drawn for. */
  readonly payload: FormulaPayloadBody;
  /** The lanes to draw and their titles, as `lineagePayload()` reads `datasetNames`. Default: every entry whose dashboard is this one, titled as the body has it. */
  readonly datasetNames?: { [id: string]: string };
  /**
   * The length the token in the viewer page URL expands to at deploy (a default distribution domain is unknown until
   * then); `budget()` and `url()` add it to the URL's literal parts. Default: the length of a `<14-character label>.cloudfront.net`
   * domain. Not read when `domainNames` makes the viewer URL a literal.
   */
  readonly assumedViewerUrlLength?: number;
}

export interface QuickSightDashboardProps {
  readonly source: Dashboard;
  /** Supplies `${katex_widget_url}`, `${formulas_base_url}` and, with `lineage`, `${lineage_viewer_url}`. Required when the definition uses any of them. */
  readonly staticAssets?: StaticAssets;
  /**
   * Builds the swimlane URL that replaces `${lineage_viewer_url}`: the viewer page from `staticAssets` plus the `#v=1&l=` fragment
   * `lineagePayload(payload, <the payload's dashboard id>, datasetNames).url()` encodes. Required when the definition carries that
   * placeholder; a `budget().tight` result is a synth warning and a URL past 2048 characters fails synth (`ContentUrlTooLongError`).
   */
  readonly lineage?: LineageUrlProps;
  /**
   * Console URL pattern with `${region}`, `${partition}`, `${account}` and `${id}`; supplies `${dashboard_self_url}`.
   * Precedence: this prop, then the source's `QuickSightApp.consoleUrlPattern`, then `CdkConstants.DEFAULT_CONSOLE_URL_PATTERN`.
   */
  readonly consoleUrlPattern?: string;
  /** Further `${name}` placeholders and their values, `${logo_html_url}` among them. */
  readonly placeholders?: { [name: string]: string };
}

const RESERVED_PLACEHOLDERS = [
  CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER,
  CdkConstants.LINEAGE_VIEWER_URL_PLACEHOLDER,
  CdkConstants.FORMULAS_BASE_URL_PLACEHOLDER,
  CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER,
];

/**
 * The length the domain token of a default distribution expands to (`<14-character label>.cloudfront.net`). The widgets
 * budget counts an assumed length per token on top of the URL's literal parts, so this is the token's length, not the
 * whole URL's.
 */
const DEFAULT_ASSUMED_VIEWER_URL_LENGTH = 'd111111abcdef8.cloudfront.net'.length;

interface Pending {
  readonly lineageGiven: boolean;
  readonly substitutions: { [name: string]: string };
  readonly hints: { [name: string]: string };
}

/** Emits a core `Dashboard` as `AWS::QuickSight::Dashboard`, with the static-asset, self-URL and caller placeholders substituted. */
export class QuickSightDashboard extends QuickSightResourceAdapter {
  private static consoleUrlOf(
    scope: Construct,
    id: string,
    props: QuickSightDashboardProps,
  ): string {
    const root = props.source.node.root;
    const appPattern = root instanceof QuickSightApp ? root.consoleUrlPattern : undefined;
    const pattern =
      props.consoleUrlPattern ?? appPattern ?? CdkConstants.DEFAULT_CONSOLE_URL_PATTERN;
    if (!pattern.includes('${id}')) {
      throw new Error(
        `${scope.node.path}/${id}: consoleUrlPattern must contain \${id}; got ${JSON.stringify(pattern)}`,
      );
    }
    // The stack is where the dashboard deploys, so its region, partition and account are the URL's; with a
    // concrete env they are literals (partition under the enablePartitionLiterals flag), otherwise tokens.
    const stack = Stack.of(scope);
    const substitutions: { [token: string]: string } = {
      '${region}': stack.region,
      '${partition}': stack.partition,
      '${account}': stack.account,
      '${id}': props.source.resourceId,
    };
    // One pass over the pattern, as core's dashboardUrl does: a substituted value is never scanned again.
    return pattern.replace(
      /\$\{(?:region|partition|account|id)\}/g,
      (token) => substitutions[token]!,
    );
  }

  // Handed from the constructor to _prepareProperties across the super() call; cleared right after.
  private static pending?: Pending;

  /**
   * The swimlane URL for `${lineage_viewer_url}`. Core builds the FormulaPayloadBody and stops, because @cfq/widgets
   * depends on @cfq/core and not the reverse; this adapter holds both, so it calls lineagePayload(), budget() and url().
   * Without `lineage` or `staticAssets` nothing is built and the placeholder stays for _prepareProperties to refuse.
   */
  private static lineageUrlOf(
    scope: Construct,
    id: string,
    props: QuickSightDashboardProps,
  ): { url?: string; budget?: UrlBudget } {
    const viewerUrl = props.staticAssets?.lineageViewerUrl;
    if (props.lineage === undefined || viewerUrl === undefined) return {};
    const ids = props.lineage.payload.dashboards.map((d) => d.id);
    if (ids.length !== 1) {
      throw new Error(
        `${scope.node.path}/${id}: lineage.payload must carry exactly one dashboard; it has: ${ids.join(', ') || 'none'}`,
      );
    }
    const options = {
      // A default distribution domain is a token until deploy, so its length is assumed; a custom domain is a literal and needs none.
      assumedViewerUrlLength:
        props.lineage.assumedViewerUrlLength ??
        (Token.isUnresolved(viewerUrl) ? DEFAULT_ASSUMED_VIEWER_URL_LENGTH : undefined),
    };
    const swimlane = lineagePayload(props.lineage.payload, ids[0], props.lineage.datasetNames);
    return { budget: swimlane.budget(viewerUrl, options), url: swimlane.url(viewerUrl, options) };
  }

  /** With `lineage` given the adapter appends the fragment, so `${lineage_viewer_url}` must stand alone in its value: a fragment written after it by hand would double up. */
  private static assertBareLineagePlaceholder(node: any, path: string): void {
    const placeholder = CdkConstants.LINEAGE_VIEWER_URL_PLACEHOLDER;
    if (typeof node === 'string') {
      if (node.includes(placeholder) && node !== placeholder) {
        throw new Error(
          `${path}: ${placeholder} must stand alone in its value when lineage is given (the adapter appends the swimlane fragment); got ${JSON.stringify(node)}`,
        );
      }
    } else if (Array.isArray(node)) {
      node.forEach((n, i) => QuickSightDashboard.assertBareLineagePlaceholder(n, `${path}[${i}]`));
    } else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node))
        QuickSightDashboard.assertBareLineagePlaceholder(v, `${path}.${k}`);
    }
  }

  public readonly cfn: CfnDashboard;
  /** The dashboard's console URL, as substituted for `${dashboard_self_url}`. */
  public readonly consoleUrl: string;

  constructor(scope: Construct, id: string, props: QuickSightDashboardProps) {
    if (props.source.resourceType !== ResourceType.DASHBOARD) {
      throw new Error(
        `${scope.node.path}/${id}: QuickSightDashboard adapts a Dashboard, got ${props.source.resourceType} (${props.source.node.id})`,
      );
    }
    // A caller may write a key bare (`logo`) or as `${logo}`; everything below works on the `${name}` spelling,
    // so the reserved refusal, the substitution and the leftover check see one form. A key that is neither
    // shape is left as written for Placeholders.substitute to refuse by name.
    const callerPlaceholders = Object.fromEntries(
      Object.entries(props.placeholders ?? {}).map(([k, v]) => [
        /^[a-z][a-z0-9_]*$/.test(k) ? `\${${k}}` : k,
        v,
      ]),
    );
    const reservedKeys = Object.keys(callerPlaceholders).filter((k) =>
      RESERVED_PLACEHOLDERS.includes(k),
    );
    if (reservedKeys.length > 0) {
      // The four names are the adapter's own substitutions; a caller's value for one would silently replace the asset URL or the self URL.
      throw new Error(
        `${scope.node.path}/${id}: placeholders may not name a reserved placeholder (${reservedKeys.join(', ')}); ${CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER}, ${CdkConstants.LINEAGE_VIEWER_URL_PLACEHOLDER} and ${CdkConstants.FORMULAS_BASE_URL_PLACEHOLDER} come from staticAssets and ${CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER} from consoleUrlPattern`,
      );
    }
    const consoleUrl = QuickSightDashboard.consoleUrlOf(scope, id, props);
    const lineage = QuickSightDashboard.lineageUrlOf(scope, id, props); // url() throws ContentUrlTooLongError past 2048 characters; it surfaces from this constructor
    // _prepareProperties runs inside the base constructor, before any field of this class can be assigned,
    // so what it needs is handed over through this slot, written and cleared within one synchronous call.
    QuickSightDashboard.pending = {
      lineageGiven: props.lineage !== undefined,
      substitutions: {
        ...callerPlaceholders,
        [CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER]: consoleUrl,
        ...(props.staticAssets
          ? {
              [CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER]: props.staticAssets.widgetUrl,
              [CdkConstants.FORMULAS_BASE_URL_PLACEHOLDER]: props.staticAssets.formulasBaseUrl,
            }
          : {}),
        // the whole swimlane URL, page plus fragment; absent without lineage, so the placeholder is refused rather than filled with an empty viewer
        ...(lineage.url !== undefined
          ? { [CdkConstants.LINEAGE_VIEWER_URL_PLACEHOLDER]: lineage.url }
          : {}),
      },
      hints: {
        [CdkConstants.KATEX_WIDGET_URL_PLACEHOLDER]: 'pass staticAssets',
        [CdkConstants.LINEAGE_VIEWER_URL_PLACEHOLDER]:
          'pass staticAssets and lineage: the adapter builds the swimlane URL from lineage.payload',
        [CdkConstants.FORMULAS_BASE_URL_PLACEHOLDER]: 'pass staticAssets',
        [CdkConstants.DASHBOARD_SELF_URL_PLACEHOLDER]:
          'internal error: the self URL is always supplied',
      },
    };
    try {
      super(scope, id, props.source, 'DashboardId');
    } finally {
      QuickSightDashboard.pending = undefined;
    }
    this.cfn = this.cfnResource as CfnDashboard;
    this.consoleUrl = consoleUrl;
    // The page a ContentUrl names must exist before the dashboard is created, or QuickSight renders a 403 widget.
    if (props.staticAssets) this.node.addDependency(props.staticAssets.deployment);
    if (lineage.budget?.tight) {
      // UrlBudget.tight is a flag because a library has no warning channel; this is the one warning the package emits.
      Annotations.of(this).addWarning(
        `the lineage viewer URL is tight: ${lineage.budget.used} of ${CONTENT_URL_MAX} characters used, ${lineage.budget.remaining} left (under ${MARGIN_WARNING_THRESHOLD}); narrow lineage.datasetNames or shorten the viewer domain before the payload grows`,
      );
    }
  }

  /** `CfnDashboard` requires `name`, and the service refuses a dashboard without one. @internal */
  protected _requiredProperties(): string[] {
    return ['Name'];
  }

  /** @internal */
  protected _prepareProperties(properties: { [key: string]: any }): { [key: string]: any } {
    const { lineageGiven, substitutions, hints } = QuickSightDashboard.pending!;
    if (lineageGiven) QuickSightDashboard.assertBareLineagePlaceholder(properties, this.node.path);
    const out = Placeholders.substitute(properties, substitutions);
    const names = [...new Set([...RESERVED_PLACEHOLDERS, ...Object.keys(substitutions)])];
    // Leftovers are read from a pass with every value blanked, so text a value itself spells is never reported.
    // The one exception is a reserved placeholder that a value names and nothing fills: the first pass writes it
    // out literally, so the blanked value keeps exactly those spellings and the check reports them.
    const unfilledReserved = RESERVED_PLACEHOLDERS.filter((r) => !Object.hasOwn(substitutions, r));
    const blanked = Object.fromEntries(
      Object.entries(substitutions).map(([k, v]) => [
        k,
        RESERVED_PLACEHOLDERS.includes(k)
          ? ''
          : unfilledReserved.filter((r) => v.includes(r)).join(''),
      ]),
    );
    const unfilled = Placeholders.substitute(properties, blanked);
    const remaining = Placeholders.findRemaining(unfilled, names);
    if (remaining.length > 0) {
      const lines = remaining.map((r) => {
        const name = r.slice(r.lastIndexOf(': ') + 2);
        // an own key only: a leftover named "constructor" must not read a member of Object.prototype
        // a caller-named or unknown ${name} is the caller's to supply
        return `${r} (${Object.hasOwn(hints, name) ? hints[name] : 'pass placeholders'})`;
      });
      throw new Error(
        `${this.node.path}: unresolved placeholders in the dashboard definition: ${lines.join('; ')}`,
      );
    }
    return out;
  }

  /** @internal */
  protected _createCfnResource(props: { [key: string]: any }): CfnResource {
    // The L1 requires a name; the base renders the source's `Name` whenever the source has one.
    return new RawDashboard(this, 'Resource', {
      name: this.source.resourceId,
      ...props,
    } as CfnDashboardProps);
  }
}
