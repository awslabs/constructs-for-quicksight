// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { ResourcePermission } from '../generated';
import {
  AppIdentity,
  isWholeToken,
  mayNameSamePrincipal,
  resolveIdentity,
  resourceArn,
} from './arn';

/**
 * Action sets per resource type. "Owner" is the management set for the type and "Reader" is the narrower set
 * a consumer needs to use it; the sets are lists of `quicksight:` actions in the order they are written. The
 * dataset reader, data source reader, theme owner, analysis owner and folder owner sets are the sets the
 * Amazon QuickSight Developer Guide grants in its examples for the matching Update...Permissions operation; the
 * dashboard reader is the same three actions as that guide's dashboard example. No Developer Guide example for the
 * topic sets was read; their actions are in the IAM action list for the `quicksight` prefix. The examples are the
 * guide's pages for UpdateDashboardPermissions, UpdateAnalysisPermissions, UpdateDataSetPermissions,
 * UpdateDataSourcePermissions, UpdateThemePermissions and UpdateFolderPermissions:
 * https://docs.aws.amazon.com/quicksight/latest/developerguide/update-dashboard-permissions.html
 * https://docs.aws.amazon.com/quicksight/latest/developerguide/update-analysis-permissions.html
 * https://docs.aws.amazon.com/quicksight/latest/developerguide/update-data-set-permissions.html
 * https://docs.aws.amazon.com/quicksight/latest/developerguide/update-data-source-permissions.html
 * https://docs.aws.amazon.com/quicksight/latest/developerguide/update-theme-permissions.html
 * https://docs.aws.amazon.com/quicksight/latest/developerguide/update-folder-permissions.html
 * The principal forms are described at
 * https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ResourcePermission.html
 */
export class QuickSightActions {
  public static readonly DASHBOARD_OWNER: string[] = Object.freeze([
    'quicksight:DescribeDashboard',
    'quicksight:ListDashboardVersions',
    'quicksight:UpdateDashboardPermissions',
    'quicksight:QueryDashboard',
    'quicksight:UpdateDashboard',
    'quicksight:DeleteDashboard',
    'quicksight:DescribeDashboardPermissions',
    'quicksight:UpdateDashboardPublishedVersion',
  ]) as string[];
  public static readonly DASHBOARD_READER: string[] = Object.freeze([
    'quicksight:DescribeDashboard',
    'quicksight:ListDashboardVersions',
    'quicksight:QueryDashboard',
  ]) as string[];
  public static readonly DATA_SET_OWNER: string[] = Object.freeze([
    'quicksight:DescribeDataSet',
    'quicksight:DescribeDataSetPermissions',
    'quicksight:PassDataSet',
    'quicksight:DescribeIngestion',
    'quicksight:ListIngestions',
    'quicksight:UpdateDataSet',
    'quicksight:DeleteDataSet',
    'quicksight:CreateIngestion',
    'quicksight:CancelIngestion',
    'quicksight:UpdateDataSetPermissions',
  ]) as string[];
  public static readonly DATA_SET_READER: string[] = Object.freeze([
    'quicksight:DescribeDataSet',
    'quicksight:DescribeDataSetPermissions',
    'quicksight:PassDataSet',
    'quicksight:DescribeIngestion',
    'quicksight:ListIngestions',
  ]) as string[];
  public static readonly DATA_SOURCE_OWNER: string[] = Object.freeze([
    'quicksight:DescribeDataSource',
    'quicksight:DescribeDataSourcePermissions',
    'quicksight:PassDataSource',
    'quicksight:UpdateDataSource',
    'quicksight:DeleteDataSource',
    'quicksight:UpdateDataSourcePermissions',
  ]) as string[];
  public static readonly DATA_SOURCE_READER: string[] = Object.freeze([
    'quicksight:DescribeDataSource',
    'quicksight:DescribeDataSourcePermissions',
    'quicksight:PassDataSource',
  ]) as string[];
  public static readonly THEME_OWNER: string[] = Object.freeze([
    'quicksight:ListThemeVersions',
    'quicksight:UpdateThemeAlias',
    'quicksight:DescribeThemeAlias',
    'quicksight:UpdateThemePermissions',
    'quicksight:DeleteThemeAlias',
    'quicksight:DeleteTheme',
    'quicksight:ListThemeAliases',
    'quicksight:DescribeTheme',
    'quicksight:CreateThemeAlias',
    'quicksight:UpdateTheme',
    'quicksight:DescribeThemePermissions',
  ]) as string[];
  public static readonly THEME_READER: string[] = Object.freeze([
    'quicksight:DescribeTheme',
    'quicksight:ListThemeVersions',
    'quicksight:DescribeThemeAlias',
    'quicksight:ListThemeAliases',
  ]) as string[];
  public static readonly TOPIC_OWNER: string[] = Object.freeze([
    'quicksight:DescribeTopic',
    'quicksight:DescribeTopicRefresh',
    'quicksight:ListTopicRefreshSchedules',
    'quicksight:DescribeTopicRefreshSchedule',
    'quicksight:DeleteTopic',
    'quicksight:UpdateTopic',
    'quicksight:CreateTopicRefreshSchedule',
    'quicksight:DeleteTopicRefreshSchedule',
    'quicksight:UpdateTopicRefreshSchedule',
    'quicksight:DescribeTopicPermissions',
    'quicksight:UpdateTopicPermissions',
  ]) as string[];
  public static readonly TOPIC_READER: string[] = Object.freeze([
    'quicksight:DescribeTopic',
  ]) as string[];
  public static readonly ANALYSIS_OWNER: string[] = Object.freeze([
    'quicksight:RestoreAnalysis',
    'quicksight:UpdateAnalysisPermissions',
    'quicksight:DeleteAnalysis',
    'quicksight:DescribeAnalysisPermissions',
    'quicksight:QueryAnalysis',
    'quicksight:DescribeAnalysis',
    'quicksight:UpdateAnalysis',
  ]) as string[];
  public static readonly ANALYSIS_READER: string[] = Object.freeze([
    'quicksight:DescribeAnalysis',
    'quicksight:QueryAnalysis',
  ]) as string[];
  public static readonly FOLDER_OWNER: string[] = Object.freeze([
    'quicksight:CreateFolder',
    'quicksight:DescribeFolder',
    'quicksight:UpdateFolder',
    'quicksight:DeleteFolder',
    'quicksight:CreateFolderMembership',
    'quicksight:DeleteFolderMembership',
    'quicksight:DescribeFolderPermissions',
    'quicksight:UpdateFolderPermissions',
  ]) as string[];
  public static readonly FOLDER_VIEWER: string[] = Object.freeze([
    'quicksight:DescribeFolder',
  ]) as string[];

  private constructor() {}
}

function requireNonEmpty(name: string, value: string): void {
  if (value === '') {
    throw new Error(`Permissions: ${name} must not be empty`);
  }
}

/**
 * True for an unresolved CDK token standing for a whole string, such as `${Token[TOKEN.123]}` (what `CfnParameter.valueAsString`
 * or `Fn.importValue` hands a construct before synthesis). Core knows the shape and imports nothing from the CDK: the literal
 * value does not exist yet, so a name patterns cannot judge, and the CDK adapter resolves it at synth, where the service checks
 * the resolved name. A string that mixes literal text with a token is not token-shaped and is judged as a literal. Module-private:
 * core exports no module-level function.
 */
function isTokenShaped(value: string): boolean {
  return isWholeToken(value);
}

/**
 * A namespace name: the pattern the API reference gives the `Namespace` field of CreateNamespace, RegisterUser and CreateGroup
 * (`^[a-zA-Z0-9._-]*$`, at most 64 characters; https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateNamespace.html),
 * and not empty, which is this library's rule: the pattern admits the empty string, and a `namespace/` ARN names nothing. A name is
 * a literal or a whole unresolved CDK token; a token is not pattern-checked (see `isTokenShaped`).
 */
const NAMESPACE_NAME = /^[a-zA-Z0-9._-]{1,64}$/;

/**
 * A user or group name: the pattern the API reference gives `UserName` of RegisterUser and `GroupName` of CreateGroup, the code
 * points U+0020 to U+00FF, one or more (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_RegisterUser.html). It
 * admits a space, a no-break space and a slash (an IAM role session user is `Role/session`), so a name made of whitespace alone,
 * which names nobody, is refused by this library's own rule: a name holds a character other than whitespace. A name is a literal
 * or a whole unresolved CDK token; a token is not pattern-checked (see `isTokenShaped`).
 */
const PRINCIPAL_NAME = /^[\x20-\xFF]+$/;
// At least one character outside Unicode White_Space: JS `\s` omits U+0085 (NEL), which the API pattern's range admits, so it is
// excluded by its escape (the code point is named in words here and written `\x85`).
const HAS_NON_WHITESPACE = /[^\s\x85]/;

function requireNamespaceName(name: string, value: string): void {
  requireNonEmpty(name, value);
  if (!isTokenShaped(value) && !NAMESPACE_NAME.test(value)) {
    throw new Error(
      `Permissions: ${name} ${JSON.stringify(value)} must match ${NAMESPACE_NAME.source} (the QuickSight API's pattern for a namespace name, at most 64 characters)`,
    );
  }
}

function requirePrincipalName(name: string, value: string): void {
  requireNonEmpty(name, value);
  if (isTokenShaped(value)) {
    return;
  }
  if (!PRINCIPAL_NAME.test(value) || !HAS_NON_WHITESPACE.test(value)) {
    throw new Error(
      `Permissions: ${name} ${JSON.stringify(value)} must match ${PRINCIPAL_NAME.source} (the QuickSight API's pattern for a user or group name) and hold a character other than whitespace`,
    );
  }
}

/**
 * `quicksight:` and an action name of letters and digits, such as `quicksight:DescribeDashboard`. This is the library's own rule:
 * the API reference gives ResourcePermission `Actions` a length bound and no pattern
 * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ResourcePermission.html). Digits are admitted so an action the
 * service adds later with a digit in its name is not refused here with no way round; what stays refused is a space, a hyphen and a
 * wildcard, none of which an action name holds.
 */
const QUICKSIGHT_ACTION = /^quicksight:[A-Za-z0-9]+$/;

export class Permissions {
  public static user(
    identity: AppIdentity,
    namespaceName: string,
    userName: string,
    actions: string[],
  ): ResourcePermission {
    requireNamespaceName('namespaceName', namespaceName);
    requirePrincipalName('userName', userName);
    return Permissions.principal(
      resourceArn(resolveIdentity(identity), 'user', `${namespaceName}/${userName}`),
      actions,
    );
  }
  public static group(
    identity: AppIdentity,
    namespaceName: string,
    groupName: string,
    actions: string[],
  ): ResourcePermission {
    requireNamespaceName('namespaceName', namespaceName);
    requirePrincipalName('groupName', groupName);
    return Permissions.principal(
      resourceArn(resolveIdentity(identity), 'group', `${namespaceName}/${groupName}`),
      actions,
    );
  }
  /** Everyone in the namespace; this is how a dashboard becomes discoverable in search. `namespacePrincipal`, not `namespace`: C# reserved word (jsii JSII5018). */
  public static namespacePrincipal(
    identity: AppIdentity,
    namespaceName: string,
    actions: string[],
  ): ResourcePermission {
    requireNamespaceName('namespaceName', namespaceName);
    return Permissions.principal(
      resourceArn(resolveIdentity(identity), 'namespace', namespaceName),
      actions,
    );
  }
  public static principal(arn: string, actions: string[]): ResourcePermission {
    requireNonEmpty('arn', arn);
    if (actions.length === 0) {
      throw new Error('Permissions: actions must not be empty');
    }
    for (const a of actions) {
      if (!a.startsWith('quicksight:')) {
        throw new Error(`Permissions: action ${JSON.stringify(a)} is not a quicksight: action`);
      }
      if (!QUICKSIGHT_ACTION.test(a)) {
        throw new Error(
          `Permissions: action ${JSON.stringify(a)} must be quicksight: and an action name of letters and digits only, such as quicksight:DescribeDashboard`,
        );
      }
    }
    return { principal: arn, actions: [...actions] };
  }
  /** One entry per principal across every set; this library refuses a repeat rather than merging it. */
  public static merge(...sets: ResourcePermission[][]): ResourcePermission[] {
    const seen = new Set<string>();
    const out: ResourcePermission[] = [];
    for (const set of sets) {
      for (const p of set) {
        if (seen.has(p.principal)) {
          throw new Error(
            `Permissions: principal "${p.principal}" appears twice; merge the action sets`,
          );
        }
        // An arn with a placeholder in its account or region slot and the same arn written out are two strings and one principal
        // once the placeholder is filled; the service refuses the duplicate grant, so the pair is refused here.
        for (const earlier of seen) {
          if (mayNameSamePrincipal(earlier, p.principal)) {
            throw new Error(
              `Permissions: principal "${p.principal}" may name the same principal as "${earlier}"; merge the action sets`,
            );
          }
        }
        seen.add(p.principal);
        // A copy of each grant, so a caller who changes its grant object (or its action list) after the merge changes nothing
        // the merged list renders.
        out.push({ ...p, actions: Array.isArray(p.actions) ? [...p.actions] : p.actions });
      }
    }
    return out;
  }

  private constructor() {}
}
