// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CfnResource, Fn, Lazy, Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { ResourceType } from '@cfq/core';
import type {
  DataSet,
  DefinitionResource,
  QuickSightResource,
  ResolvedDataSetDeclaration,
} from '@cfq/core';
import { AdapterRegistry } from './registry';
import type { RawPropertiesResource } from './raw-properties';

/** `DataSetId` to `dataSetId`: the name a typed L1 constructor property has. */
function camelCase(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * Shared behavior of every QuickSight* adapter construct.
 *
 * The core resource's `toCloudFormation().properties` is the exact CloudFormation JSON. The subclass creates a typed
 * L1 from `rawPropertiesClass`, handing it the camelCase constructor properties (so its required members and typed
 * fields are filled), and the base then gives the L1 the JSON itself to render: `AwsAccountId` is the stack's account,
 * never the core app's, and every other value is a `Lazy` so that, at synth, every string equal to a dependency's core
 * ARN is rewritten to that dependency's `Fn::GetAtt Arn` and every `${cfq:dataset:<identifier>}` placeholder, through
 * the source's declaration map, to the `Fn::GetAtt Arn` of the DataSet adapter bound there; an adapter created before
 * its dependency's adapter still gets the right ARN. Empty maps, members the installed aws-cdk-lib does not model and
 * PascalCase bodies reach the template as core wrote them.
 */
export abstract class QuickSightResourceAdapter extends Construct {
  /** The placeholder core writes for `DataSetIdentifierDeclaration.dataSetArn`; the capture is the identifier. */
  private static readonly DATASET_PLACEHOLDER = /^\$\{cfq:dataset:([^}]+)\}$/;
  /** The same placeholder anywhere in a string; as a split separator the capture is the identifier, at every odd index. */
  private static readonly EMBEDDED_DATASET_PLACEHOLDER = /\$\{cfq:dataset:([^}]+)\}/g;

  public readonly source: QuickSightResource;
  public readonly cfnResource: CfnResource;
  public readonly stack: Stack;
  /** @internal */
  protected readonly _idPropertyName: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  private readonly properties: { [key: string]: any };
  /** Core ARN to the token of the dependency adapter's attrArn. */
  private readonly arnRewrites = new Map<string, string>();
  /** Dependencies with no adapter yet. */
  private readonly unresolved = new Set<QuickSightResource>();

  /**
   * @param idPropertyName the top-level id property of the core resource; an empty string means the resource
   * has none, and nothing is checked or removed.
   */
  protected constructor(
    scope: Construct,
    id: string,
    source: QuickSightResource,
    idPropertyName: string,
  ) {
    super(scope, id);
    this.source = source;
    this._idPropertyName = idPropertyName;
    this.stack = Stack.of(this);

    // The registry is asked before anything is built, so a second adaptation leaves no half-built construct.
    const registry = AdapterRegistry.of(this);
    const existing = registry.find(source);
    if (existing) {
      scope.node.tryRemoveChild(id);
      throw new Error(
        `core resource ${source.node.path} is already adapted by ${existing.node.path}; ${this.node.path} cannot adapt it again`,
      );
    }

    const cfn = source.toCloudFormation();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
    const body: { [key: string]: any } = { ...cfn.properties };
    if (idPropertyName !== '') {
      if (idPropertyName in body && body[idPropertyName] !== source.resourceId) {
        throw new Error(
          `${this.node.path}: core ${idPropertyName} ${JSON.stringify(body[idPropertyName])} does not equal resourceId ${JSON.stringify(source.resourceId)}`,
        );
      }
      delete body[idPropertyName];
    }
    delete body.AwsAccountId;
    this.properties = this._prepareProperties(body);

    // The L1's own required-property check would name the CDK construct and the camelCase field; this one names
    // the core resource and the member CloudFormation wants, before any L1 exists.
    for (const name of this._requiredProperties()) {
      if (this.properties[name] === undefined) {
        throw new Error(
          `${this.node.path}: core ${source.resourceType} ${source.node.path} has no ${name}, which ${cfn.cfnType} requires; set it on the core resource`,
        );
      }
    }

    // The L1 gets plain camelCase constructor properties for its required members and typed fields, and renders the
    // JSON below instead of what its converter would make of them.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
    const identity: { [key: string]: any } = { AwsAccountId: this.stack.account };
    if (idPropertyName !== '') identity[idPropertyName] = source.resourceId;
    const constructorProps = Object.fromEntries(
      Object.entries({ ...identity, ...this.properties }).map(([k, v]) => [camelCase(k), v]),
    );
    this.cfnResource = this._createCfnResource(constructorProps);
    const raw = this.cfnResource as unknown as Partial<RawPropertiesResource>;
    if (typeof raw._setRawProperties !== 'function') {
      throw new Error(
        `${this.node.path}: _createCfnResource must return an instance of rawPropertiesClass(<L1 class>)`,
      );
    }
    raw._setRawProperties({
      ...identity,
      ...Object.fromEntries(
        Object.keys(this.properties).map((name) => [
          name,
          Lazy.any({ produce: () => this.rewriteArns(this.properties[name]) }),
        ]),
      ),
    });

    for (const dependency of source.dependencies()) {
      this.unresolved.add(dependency);
      registry.whenRegistered(dependency, this);
    }
    registry.register(this);

    this.node.addValidation({
      validate: () =>
        [...this.unresolved].map(
          (dep) =>
            `${this.node.path}: dependency ${dep.node.id} (${dep.resourceType} ${dep.resourceId}) has no adapter in this CDK app; adapt it with a QuickSight* construct or QuickSightStack`,
        ),
    });
  }

  /**
   * Create the typed L1 (an instance of `rawPropertiesClass(<L1 class>)`) from `props`, the core JSON's top-level
   * properties in camelCase, the stack's account and the id included. The L1 does not render `props`: the base gives
   * it the JSON to render once it exists. `props` fills the L1's required members and typed fields.
   * @internal
   */
  protected abstract _createCfnResource(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
    props: { [key: string]: any },
  ): CfnResource;

  /**
   * The top-level properties, beyond `AwsAccountId` and the id, that the L1's constructor requires (the schema's
   * required members the installed aws-cdk-lib models as non-optional: a DataSource's `Name` and `Type`, say). A
   * source without one is refused before the L1 is built, naming the core resource and the member. The default
   * requires nothing.
   * @internal
   */
  protected _requiredProperties(): string[] {
    return [];
  }

  /**
   * Hook for subclasses that transform properties before they are placed (the dashboard's placeholders).
   * @internal
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected _prepareProperties(properties: { [key: string]: any }): { [key: string]: any } {
    return properties;
  }

  /**
   * Called by the registry when a dependency's adapter exists, now or later. Public because the registry calls
   * it across instances, which a protected member would not allow.
   * @internal
   */
  public _onDependencyRegistered(
    dependency: QuickSightResource,
    adapter: QuickSightResourceAdapter,
  ): void {
    this.unresolved.delete(dependency);
    this.arnRewrites.set(dependency.arn, adapter.cfnResource.getAtt('Arn').toString());
    if (adapter.stack === this.stack) {
      this.cfnResource.addDependency(adapter.cfnResource);
    } else {
      this.stack.addDependency(adapter.stack, `${this.node.path} depends on ${adapter.node.path}`);
    }
  }

  private rewriteArns(value: unknown): unknown {
    if (typeof value === 'string') {
      const rewritten = this.arnRewrites.get(value);
      if (rewritten !== undefined) return rewritten;
      const placeholder = QuickSightResourceAdapter.DATASET_PLACEHOLDER.exec(value);
      if (placeholder) return this.resolveDataSetPlaceholder(placeholder[1]);
      // A placeholder inside a longer string: the ARN is a token, so the string becomes a join with the token kept whole.
      const pieces = value.split(QuickSightResourceAdapter.EMBEDDED_DATASET_PLACEHOLDER);
      if (pieces.length === 1) return value;
      return Fn.join(
        '',
        pieces
          .map((piece, i) => (i % 2 === 1 ? this.resolveDataSetPlaceholder(piece) : piece))
          .filter((piece) => piece !== ''),
      );
    }
    if (Array.isArray(value)) return value.map((v) => this.rewriteArns(v));
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.rewriteArns(v)]));
    }
    return value;
  }

  /**
   * The source's declaration rows, `{ identifier, dataSet? | dataSetArn? }`: the one structure every
   * resolver uses, which synth writes into `ManifestEntry.datasets`. A Dashboard or Analysis declares it through
   * `declarations()` on `DefinitionResource`, their abstract base (every identifier already filled, so no default
   * is applied here). A DataSet has a map of its own: its v3 parents bound through `ParentDataSet.dataSet`, keyed by
   * the source table id each is registered under, read through the public `DataSet.boundParents()`. Both are read off
   * the live construct, never the manifest or props. Any other resource has an empty map. The read is keyed on
   * `resourceType`, and runs at synth inside the Lazy, so a DataSet declared after the dashboard, or a parent adapted
   * after its child, is seen.
   */
  private datasetBindings(): ResolvedDataSetDeclaration[] {
    const declares =
      this.source.resourceType === ResourceType.DASHBOARD ||
      this.source.resourceType === ResourceType.ANALYSIS;
    return declares
      ? (this.source as DefinitionResource).declarations()
      : this.source.resourceType === ResourceType.DATA_SET
        ? (this.source as DataSet).boundParents()
        : [];
  }

  /** Runs at synth, when every adapter of the app exists; the GetAtt it returns orders the two resources. */
  private resolveDataSetPlaceholder(identifier: string): string {
    const binding = this.datasetBindings().find((d) => d.identifier === identifier);
    if (!binding) {
      throw new Error(
        `${this.node.path}: \${cfq:dataset:${identifier}} is not a declaration of ${this.source.node.id} (no DataSetDeclaration has identifier ${JSON.stringify(identifier)}); declare it in dataSets or fix the definition`,
      );
    }
    // An external dataset: core writes the declared ARN into the definition, so no placeholder is expected
    // for it; used as given.
    if (!binding.dataSet) return binding.dataSetArn as string;
    // The binding holds the DataSet construct, so the lookup is by object: another app's DataSet with the same
    // path or resourceId is never a candidate.
    const found = AdapterRegistry.of(this).find(binding.dataSet);
    if (!found) {
      throw new Error(
        `${this.node.path}: \${cfq:dataset:${identifier}} binds to the DataSet with resourceId ${JSON.stringify(binding.dataSet.resourceId)}, which is not adapted in this CDK app; adapt it with QuickSightDataSet or QuickSightStack`,
      );
    }
    return found.cfnResource.getAtt('Arn').toString();
  }
}
