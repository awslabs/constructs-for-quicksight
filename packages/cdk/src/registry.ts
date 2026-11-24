// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { IConstruct } from 'constructs';
import { QuickSightResource } from '@cfq/core';
import type { QuickSightResourceAdapter } from './adapter-base';

const REGISTRIES = new WeakMap<IConstruct, AdapterRegistry>();

/**
 * One registry per CDK app root, keyed by the core resource object. A core resource's construct path is relative to
 * its own QuickSightApp, so two apps (two Stages) hold resources with the same path; the object is the identity.
 * Internal: not exported from the package index.
 */
export class AdapterRegistry {
  public static of(scope: IConstruct): AdapterRegistry {
    const root = scope.node.root;
    let registry = REGISTRIES.get(root);
    if (!registry) {
      registry = new AdapterRegistry();
      REGISTRIES.set(root, registry);
    }
    return registry;
  }

  private readonly adapters = new Map<QuickSightResource, QuickSightResourceAdapter>();
  private readonly waiting = new Map<QuickSightResource, QuickSightResourceAdapter[]>();

  public register(adapter: QuickSightResourceAdapter): void {
    const key = adapter.source;
    const existing = this.adapters.get(key);
    if (existing && existing !== adapter) {
      throw new Error(
        `core resource ${key.node.path} is already adapted by ${existing.node.path}; ${adapter.node.path} cannot adapt it again`,
      );
    }
    this.adapters.set(key, adapter);
    for (const dependent of this.waiting.get(key) ?? []) {
      dependent._onDependencyRegistered(key, adapter);
    }
    this.waiting.delete(key);
  }

  public find(source: QuickSightResource): QuickSightResourceAdapter | undefined {
    return this.adapters.get(source);
  }

  /** Resolve now if the dependency is registered, otherwise call back when it is. */
  public whenRegistered(
    dependency: QuickSightResource,
    dependent: QuickSightResourceAdapter,
  ): void {
    const found = this.find(dependency);
    if (found) {
      dependent._onDependencyRegistered(dependency, found);
      return;
    }
    this.waiting.set(dependency, [...(this.waiting.get(dependency) ?? []), dependent]);
  }
}
