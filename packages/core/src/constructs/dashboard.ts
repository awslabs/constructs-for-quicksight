// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import { DashboardBehavior, DayOfTheWeek, ResizeOption, SheetContentType } from '../generated';
import type {
  AnalysisDefaults,
  AssetOptions,
  DashboardPublishOptions,
  DashboardVersionDefinition,
  ResourcePermission,
} from '../generated';
import { inAppResourceId, judgeArnOfKind } from './arn';
import { DefinitionResource, gatherDeclarations } from './definition-resource';
import type { DefinitionResourceProps, RawDeclaration } from './definition-resource';
import { Permissions } from './permissions';
import { CliOperation, ResourceType } from './resource';
import type { QuickSightResource } from './resource';
import { applyApiShape, toApiJson } from './serialize';

export interface DashboardProps extends DefinitionResourceProps {
  /** Its `dataSetIdentifierDeclarations`, when present, are gathered into the base's declarations at construction; see DefinitionResource. */
  readonly definition: DashboardVersionDefinition;
  /**
   * Merged over `Dashboard.DEFAULT_PUBLISH_OPTIONS` one option at a time: an option given here replaces the default of the same
   * name, and the defaults of the options not named stay, so passing `publishOptions` to change one option does not drop the
   * others. The three defaults are this library's choice (the CreateDashboard page documents no service default for the
   * options): see `Dashboard.DEFAULT_PUBLISH_OPTIONS`. A caller who wants a
   * different value for any of the three names it here, and `Dashboard.DEFAULT_PUBLISH_OPTIONS` is public (a view of the
   * defaults, not what a rendering reads), so it can be spread into a larger options struct.
   */
  readonly publishOptions?: DashboardPublishOptions;
  /** "Anyone with the link" grants; rendered as LinkSharingConfiguration on create and GrantLinkPermissions in the permissions request. */
  readonly linkSharingPermissions?: ResourcePermission[];
  readonly versionDescription?: string;
  /**
   * Analysis ARNs linked to the dashboard; create only. An entry equal to the arn of an Analysis of the same app, or a
   * hand-written arn whose trailing `analysis/<id>` names one (in the account and region the app's identity knows; with either
   * unset the id alone decides), is a dependsOn edge to that Analysis, so the plan creates it first.
   */
  readonly linkEntities?: string[];
}

/**
 * The analysis defaults a dashboard body carries when the definition gives none: a fixed 1920px interactive grid. These three
 * consts are file-level exports of this module that the package root never re-exports, so jsii never sees a struct-valued static
 * it was not asked to carry; `DEFAULT_ANALYSIS_DEFAULTS_JSON` is the serialized form of the first.
 */
export const DEFAULT_ANALYSIS_DEFAULTS: AnalysisDefaults = {
  defaultNewSheetConfiguration: {
    interactiveLayoutConfiguration: {
      grid: {
        canvasSizeOptions: {
          screenCanvasSizeOptions: {
            resizeOption: ResizeOption.FIXED,
            optimizedViewPortWidth: '1920px',
          },
        },
      },
    },
    sheetContentType: SheetContentType.INTERACTIVE,
  },
};
export const DEFAULT_ANALYSIS_DEFAULTS_JSON = toApiJson(DEFAULT_ANALYSIS_DEFAULTS);
// The CreateDashboard page's LinkEntities pattern (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDashboard.html).
const ANALYSIS_ARN = /^arn:aws[\w-]*:quicksight:[\w-]+:\d+:analysis\/[\w-]{1,512}$/;
// Every entry is judged by the one rule every arn-typed value shares (`judgeArnOfKind`: a QuickSight analysis arn, with
// placeholders or tokens in its slots when it carries brace text, or one whole token or dynamic reference that nothing can be
// known about yet). The library's own Analysis arn under an app with no identity carries `{{account}}` and `{{region}}`, and an
// arn built with a CDK token carries `${Token[...]}`, so the service's full pattern cannot hold for either; a plain entry must
// match it as well, anchored at the end. A braced entry is held to it too: each token, dynamic reference and identity
// placeholder is replaced by a literal that fits its slot, and the page's pattern is tested on the result, so a nested id
// (`analysis/a/b`) or trailing text is refused whether or not the entry carries braces.
const BRACED = /\$\{Token\[[^\]]+\]\}|\{\{resolve:[^{}]+\}\}|\{\{region\}\}|\{\{account\}\}/g;
function withLiteralSlots(entry: string): string {
  let out = '';
  let last = 0;
  for (const match of entry.matchAll(BRACED)) {
    out += entry.slice(last, match.index);
    // The slot is told by the colons before it in the text built so far (a stand-in holds none): 1 partition, 3 region,
    // 4 account, anything later the id.
    const colons = out.split(':').length - 1;
    out += colons === 1 ? 'aws' : colons === 3 ? 'us-east-1' : colons === 4 ? '123456789012' : 'a';
    last = match.index + match[0].length;
  }
  return out + entry.slice(last);
}
function isAnalysisArn(entry: string): boolean {
  const verdict = judgeArnOfKind(entry, 'analysis');
  if (verdict === 'bad') {
    return false;
  }
  // One whole token or dynamic reference: nothing about it can be known yet.
  return verdict === 'opaque' ? true : ANALYSIS_ARN.test(withLiteralSlots(entry));
}
export const DEFAULT_OPTIONS: AssetOptions = { weekStart: DayOfTheWeek.SUNDAY };

function publishDefaults(): DashboardPublishOptions {
  return {
    dataPointMenuLabelOption: { availabilityStatus: DashboardBehavior.DISABLED },
    dataStoriesSharingOption: { availabilityStatus: DashboardBehavior.ENABLED },
    exportWithHiddenFieldsOption: { availabilityStatus: DashboardBehavior.DISABLED },
  };
}

/**
 * The publish options every rendering starts from: a deep-frozen module-private copy, so what a consumer does to the public
 * `Dashboard.DEFAULT_PUBLISH_OPTIONS` (an unfrozen view, for the jsii kernel) reaches no rendering.
 */
const PUBLISH_DEFAULTS: DashboardPublishOptions = Object.freeze(
  Object.fromEntries(
    Object.entries(publishDefaults()).map(([key, value]) => [key, Object.freeze(value)]),
  ),
) as DashboardPublishOptions;

export class Dashboard extends DefinitionResource {
  /**
   * The class's only static. These three options are this library's choice: the CreateDashboard page
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDashboard.html) lists the options and their values
   * and documents no service default for any of the three, so setting them says what this library wants shown, and a caller
   * who wants another value passes `publishOptions`.
   */
  public static readonly DEFAULT_PUBLISH_OPTIONS: DashboardPublishOptions = publishDefaults();

  /** The link grants, a new copy of what is rendered on every read; the array is frozen (a `push` throws a TypeError) and the grants are plain objects. */
  public get linkSharingPermissions(): ResourcePermission[] {
    return Object.freeze(Permissions.merge(this.renderedLinkPermissions)) as ResourcePermission[];
  }
  /** The link grants every rendering writes: a deep copy taken at construction, and the source of every read of `linkSharingPermissions`. */
  private readonly renderedLinkPermissions: ResourcePermission[];
  /**
   * The values the constructor checked, copied, and rendered from, so a props object (or the definition, the publish options or an
   * array in it) changed afterwards changes nothing: every check ran on these values.
   */
  private readonly checked: {
    readonly definition: DashboardVersionDefinition;
    readonly publishOptions: DashboardPublishOptions | undefined;
    readonly versionDescription: string | undefined;
    readonly linkEntities: readonly string[] | undefined;
  };

  constructor(scope: Construct, id: string, props: DashboardProps) {
    // One public struct array to the base: props.dataSets plus the definition's own declarations no entry names.
    super(
      scope,
      id,
      ResourceType.DASHBOARD,
      props,
      gatherDeclarations(
        scope,
        id,
        props,
        props.definition as { dataSetIdentifierDeclarations?: RawDeclaration[] },
      ),
    );
    // Every refusal goes through `_refuse`, so a refused construction leaves no node in the tree. `Permissions.merge` throws on a
    // repeated principal; the message names this prop, since one principal may sit in both `permissions` and
    // `linkSharingPermissions` legitimately and the bare merge text does not say which list repeated it.
    try {
      this.renderedLinkPermissions = Permissions.merge(props.linkSharingPermissions ?? []);
    } catch (error) {
      this._refuse(
        new Error(
          `${this.node.path}: linkSharingPermissions: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    // The bounds are the CreateDashboard page's (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateDashboard.html):
    // VersionDescription is 1 to 512 characters, and an empty string or array would be dropped or written empty without a word.
    this._refuseOptionalString('versionDescription', props.versionDescription, 512, 'description');
    // LinkEntities is at most 5 items, each 1 to 1024 characters matching the analysis arn pattern (the same page).
    this._refuseOptionalArray('linkEntities', props.linkEntities, 5, 'analysis arn');
    (props.linkEntities ?? []).forEach((entry, i) => {
      if (entry.length > 1024) {
        this._refuse(
          new Error(`${this.node.path}: linkEntities[${i}] must be 1 to 1024 characters`),
        );
      }
      if (!isAnalysisArn(entry)) {
        this._refuse(
          new Error(
            `${this.node.path}: linkEntities[${i}] must be an analysis arn (arn:aws:quicksight:<region>:<account>:analysis/<id>)`,
          ),
        );
      }
    });
    this.checked = {
      definition: this._snapshot('definition', props.definition) as DashboardVersionDefinition,
      publishOptions: this._snapshot('publishOptions', props.publishOptions) as
        DashboardPublishOptions | undefined,
      versionDescription: props.versionDescription,
      linkEntities: props.linkEntities === undefined ? undefined : [...props.linkEntities],
    };
    // A placeholders key that sits in text the resource never substitutes, then the definition's own declarations against the
    // bindings, then (as the last statement, the abstract base does not end with it) the foreign-app check.
    this._refuseUnreachablePlaceholders();
    this._refuseBadDeclarations();
    this._assertSameAppOrRefuse();
  }

  /** The console URL of this dashboard; it links to itself across sheets through `${dashboard_self_url}`. */
  public selfUrl(): string {
    return this.app.dashboardUrl(this.resourceId);
  }

  /** @internal The dashboard's console URL, which `${dashboard_self_url}` becomes. */
  protected _selfUrl(): string {
    return this.selfUrl();
  }

  protected arnKind(): string {
    return 'dashboard';
  }

  /**
   * The base's edges plus every Analysis of the app whose arn a `linkEntities` entry spells: a dashboard is created with
   * `LinkEntities` naming an analysis, so the plan must create the analysis first, and an arn written by hand adds no edge of its
   * own. The Analysis is looked up when the edges are read, not when the dashboard is built, so the order the two were
   * constructed in decides nothing. An entry that names no Analysis of this app (an arn in another account) adds none.
   */
  protected referencedResources(): QuickSightResource[] {
    return [...super.referencedResources(), ...this.linkedAnalyses()];
  }

  private linkedAnalyses(): QuickSightResource[] {
    const links = this.checked?.linkEntities;
    if (links === undefined || links.length === 0) {
      return [];
    }
    let resources: QuickSightResource[];
    try {
      resources = this.app.resources();
    } catch {
      // A tree whose root is no QuickSightApp: the foreign-app check names that, and there is nothing to look up.
      return [];
    }
    const identity = this.app.identity;
    // An entry names an Analysis of the app by the arn the app would give it (the string compared whole, which is also how an arn
    // with the identity placeholders in it matches), or by the one trailing-id rule: a hand-written arn of an in-app Analysis,
    // in the account and region the identity knows (either unset: the id alone decides), orders the Analysis first.
    return resources.filter(
      (r) =>
        r.resourceType === ResourceType.ANALYSIS &&
        links.some((l) => l === r.arn || inAppResourceId(l, 'analysis', identity) === r.resourceId),
    );
  }

  protected idFieldName(): string {
    return 'DashboardId';
  }

  /**
   * @internal The definition struct as given, with the analysis defaults and the options filled in when the caller gave none.
   */
  protected _rawDefinition(): { [key: string]: unknown } {
    const d = this.checked.definition as unknown as { [key: string]: unknown };
    return {
      ...d,
      analysisDefaults: d.analysisDefaults ?? DEFAULT_ANALYSIS_DEFAULTS,
      options: d.options ?? DEFAULT_OPTIONS,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    // The API-side pass of the generated tables: the identity today, and a future DashboardResource row takes effect with no
    // change here. CloudFormation spells the same members unshaped (cfnProperties).
    return applyApiShape(this.body(operation), 'Dashboard');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    return this.body(CliOperation.CREATE);
  }

  private body(operation: CliOperation): { [key: string]: unknown } {
    const body = this._commonBody(operation);
    body.DashboardPublishOptions = toApiJson({
      ...PUBLISH_DEFAULTS,
      ...this.checked.publishOptions,
    });
    if (this.checked.versionDescription !== undefined) {
      body.VersionDescription = this.checked.versionDescription;
    }
    if (operation === CliOperation.CREATE) {
      if (this.renderedLinkPermissions.length > 0) {
        body.LinkSharingConfiguration = { Permissions: toApiJson(this.renderedLinkPermissions) };
      }
      if (this.checked.linkEntities) {
        body.LinkEntities = [...this.checked.linkEntities];
      }
    }
    return body;
  }

  /** @internal The grants of the permissions request, with the link grants of an "anyone with the link" dashboard added. */
  protected _permissionsGrantFields(): { [key: string]: unknown } {
    const fields = super._permissionsGrantFields();
    if (this.renderedLinkPermissions.length > 0) {
      fields.GrantLinkPermissions = toApiJson(this.renderedLinkPermissions);
    }
    return fields;
  }
}
