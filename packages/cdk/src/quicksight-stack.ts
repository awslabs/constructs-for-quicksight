// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Stack, StackProps } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Analysis,
  Dashboard,
  DataSet,
  DataSource,
  Flow,
  Folder,
  QuickSightApp,
  QuickSightResource,
  RefreshSchedule,
  ResourceType,
  Space,
  Theme,
  Topic,
  TopicV2,
} from '@cfq/core';
import { duplicateResourceIdText } from '@cfq/core/assembly';
import { QuickSightResourceAdapter } from './adapter-base';
import { QuickSightAnalysis } from './analysis';
import { LineageUrlProps, QuickSightDashboard } from './dashboard';
import { QuickSightDataSet } from './data-set';
import { QuickSightDataSource } from './data-source';
import { QuickSightFlow } from './flow';
import { QuickSightFolder } from './folder';
import { AdapterRegistry } from './registry';
import { QuickSightRefreshSchedule } from './refresh-schedule';
import { QuickSightSpace } from './space';
import { StaticAssets } from './static-assets';
import { QuickSightTheme } from './theme';
import { QuickSightTopic } from './topic';
import { QuickSightTopicV2 } from './topic-v2';

export interface QuickSightStackProps extends StackProps {
  /** The core app whose every resource becomes a CloudFormation resource of this stack. */
  readonly app: QuickSightApp;
  /** Passed to every dashboard adapter. */
  readonly staticAssets?: StaticAssets;
  /** Passed to every dashboard adapter. */
  readonly consoleUrlPattern?: string;
  /** Passed to every dashboard adapter. */
  readonly placeholders?: { [name: string]: string };
  /**
   * The swimlane payload per dashboard, keyed by the dashboard's `resourceId`; each entry is passed to that
   * dashboard's adapter as `lineage`.
   */
  readonly lineage?: { [dashboardResourceId: string]: LineageUrlProps };
}

/** One `Cfn*` per core resource, created in dependency order so `DependsOn` and ARN references resolve. */
export class QuickSightStack extends Stack {
  /** The adapters, in the order they were created. */
  public readonly adapters: QuickSightResourceAdapter[];
  private readonly bySource = new Map<QuickSightResource, QuickSightResourceAdapter>();

  constructor(scope: Construct, id: string, props: QuickSightStackProps) {
    super(scope, id, props);
    const resources = props.app.resources();
    this.refuseAdaptedResources(resources);
    this.refuseUnknownLineageKeys(resources, props.lineage);
    const ordered = this.order(resources);
    this.refuseDuplicateResourceIds(ordered);
    this.adapters = ordered.map((source) => this.adapt(source, props));
  }

  /** The adapter created for `resource`; refuses a resource that is not in this stack's app. */
  public adapterFor(resource: QuickSightResource): QuickSightResourceAdapter {
    const adapter = this.bySource.get(resource);
    if (!adapter) {
      throw new Error(
        `${this.node.path}: ${resource.node.id} is not a resource of this stack's QuickSightApp`,
      );
    }
    return adapter;
  }

  /**
   * The adapter registry is shared by the whole CDK app and keyed by the core resource object, so a second stack over
   * the same core app would resolve its dependencies against the first stack's adapters (a cross-stack reference to
   * the other stage's resources). Refused here, before any adapter exists; a different core app is unaffected.
   */
  private refuseAdaptedResources(resources: QuickSightResource[]): void {
    const registry = AdapterRegistry.of(this);
    for (const resource of resources) {
      const prior = registry.find(resource);
      if (prior) {
        throw new Error(
          `${this.node.path}: core app already adapted by ${Stack.of(prior).node.path} (${resource.node.path}); one QuickSightStack per core App per CDK App`,
        );
      }
    }
  }

  /** A lineage key is a dashboard `resourceId` of the app; anything else (a construct id, say) is a mistake, not a no-op. */
  private refuseUnknownLineageKeys(
    resources: QuickSightResource[],
    lineage: QuickSightStackProps['lineage'],
  ): void {
    if (lineage === undefined) return;
    const dashboardIds = resources
      .filter((r) => r.resourceType === ResourceType.DASHBOARD)
      .map((r) => r.resourceId);
    const unknown = Object.keys(lineage).filter((key) => !dashboardIds.includes(key));
    if (unknown.length > 0) {
      throw new Error(
        `${this.node.path}: lineage names ${unknown.map((k) => JSON.stringify(k)).join(', ')}, which is not the resourceId of a dashboard of this app; the keys are resourceIds (not construct ids), and this app's dashboards are: ${dashboardIds.map((id) => JSON.stringify(id)).join(', ') || 'none'}`,
      );
    }
  }

  /**
   * Two resources that write one AWS resource are two requests for one resource: the second create would fail after the first had
   * changed AWS. `QuickSightApp.synth()` refuses them and this route never calls it, so the same rule, the one `synth()` runs
   * (`duplicateResourceIdText` of `@cfq/core/assembly`), runs here before any adapter exists, and the refusal is its text under this
   * stack's path. A resourceId is the id of one resource of one type, except that a Topic and a TopicV2 write one arn, `topic/<TopicId>`,
   * and that a RefreshSchedule's id is scoped to its data set, so two schedules with one id on two data sets are two resources.
   * `ordered` is this stack's order (dependencies first, ties by construct path), the order core writes to the manifest, so the two
   * paths are named in the same order as there.
   */
  private refuseDuplicateResourceIds(ordered: QuickSightResource[]): void {
    const duplicate = duplicateResourceIdText(ordered);
    if (duplicate !== undefined) {
      throw new Error(`${this.node.path}: ${duplicate}`);
    }
  }

  /** Stable topological order: dependencies first, ties by construct path. Refuses a cycle. */
  private order(resources: QuickSightResource[]): QuickSightResource[] {
    const byPath = new Map(resources.map((r) => [r.node.path, r]));
    const indegree = new Map<string, number>(resources.map((r) => [r.node.path, 0]));
    const dependents = new Map<string, string[]>();
    for (const r of resources) {
      for (const d of r.dependencies()) {
        // adapted elsewhere; the base adapter's validation reports it if nowhere
        if (!byPath.has(d.node.path)) continue;
        indegree.set(r.node.path, (indegree.get(r.node.path) ?? 0) + 1);
        dependents.set(d.node.path, [...(dependents.get(d.node.path) ?? []), r.node.path]);
      }
    }
    const ready = [...indegree.entries()]
      .filter(([, n]) => n === 0)
      .map(([p]) => p)
      .sort();
    const out: QuickSightResource[] = [];
    while (ready.length > 0) {
      const p = ready.shift() as string;
      out.push(byPath.get(p) as QuickSightResource);
      for (const dep of dependents.get(p) ?? []) {
        const n = (indegree.get(dep) as number) - 1;
        indegree.set(dep, n);
        if (n === 0) {
          ready.push(dep);
          ready.sort();
        }
      }
    }
    if (out.length !== resources.length) {
      const stuck = new Set(resources.filter((r) => !out.includes(r)).map((r) => r.node.path));
      throw new Error(
        `${this.node.path}: dependency cycle among QuickSight resources: ${QuickSightStack.findCycle(resources, stuck).join(' -> ')}`,
      );
    }
    return out;
  }

  /**
   * One actual cycle, by construct path in order with the first node repeated at the end (core's form). The stuck set also
   * holds everything downstream of a cycle, so the walk starts at the lexically first stuck path and follows the lexically
   * first stuck dependency until a path repeats; every stuck node has a stuck dependency, so the step is always defined.
   */
  private static findCycle(resources: QuickSightResource[], stuck: Set<string>): string[] {
    const deps = new Map(
      resources.map((r) => [r.node.path, r.dependencies().map((d) => d.node.path)] as const),
    );
    const seen: string[] = [];
    let current = [...stuck].sort()[0];
    while (!seen.includes(current)) {
      seen.push(current);
      current = [...(deps.get(current) ?? [])].sort().find((p) => stuck.has(p)) as string;
    }
    return [...seen.slice(seen.indexOf(current)), current];
  }

  private adapt(
    source: QuickSightResource,
    props: QuickSightStackProps,
  ): QuickSightResourceAdapter {
    // The core app is the root and its own id is empty, so a path never starts with it.
    const id = source.node.path.split('/').join('-');
    let adapter: QuickSightResourceAdapter;
    switch (source.resourceType) {
      case ResourceType.DATA_SOURCE:
        adapter = new QuickSightDataSource(this, id, { source: source as DataSource });
        break;
      case ResourceType.DATA_SET:
        adapter = new QuickSightDataSet(this, id, { source: source as DataSet });
        break;
      case ResourceType.ANALYSIS:
        adapter = new QuickSightAnalysis(this, id, { source: source as Analysis });
        break;
      case ResourceType.DASHBOARD:
        adapter = new QuickSightDashboard(this, id, {
          source: source as Dashboard,
          staticAssets: props.staticAssets,
          consoleUrlPattern: props.consoleUrlPattern,
          placeholders: props.placeholders,
          // an own key only: a resourceId such as "constructor" must not read a member of Object.prototype
          lineage: Object.prototype.hasOwnProperty.call(props.lineage ?? {}, source.resourceId)
            ? props.lineage?.[source.resourceId]
            : undefined,
        });
        break;
      case ResourceType.THEME:
        adapter = new QuickSightTheme(this, id, { source: source as Theme });
        break;
      case ResourceType.TOPIC:
        adapter = new QuickSightTopic(this, id, { source: source as Topic });
        break;
      case ResourceType.FOLDER:
        adapter = new QuickSightFolder(this, id, { source: source as Folder });
        break;
      case ResourceType.REFRESH_SCHEDULE:
        adapter = new QuickSightRefreshSchedule(this, id, { source: source as RefreshSchedule });
        break;
      case ResourceType.TOPIC_V2:
        adapter = new QuickSightTopicV2(this, id, { source: source as TopicV2 });
        break;
      case ResourceType.SPACE:
        adapter = new QuickSightSpace(this, id, { source: source as Space });
        break;
      case ResourceType.FLOW:
        adapter = new QuickSightFlow(this, id, { source: source as Flow });
        break;
      default:
        throw new Error(
          `${this.node.path}: no adapter for resource type ${String(source.resourceType)} (${source.node.path})`,
        );
    }
    this.bySource.set(source, adapter);
    return adapter;
  }
}
