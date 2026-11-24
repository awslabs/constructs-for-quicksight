// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { CfnResource } from 'aws-cdk-lib';

/**
 * What `QuickSightResourceAdapter` calls on the L1 its subclass returns.
 * Internal: not exported from the package index.
 */
export interface RawPropertiesResource {
  /**
   * Replace the properties the L1 renders. The bag is the CloudFormation JSON as core wrote it (PascalCase at every
   * level); its values may be tokens.
   */
  _setRawProperties(properties: { [key: string]: unknown }): void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mixin constructor
type Constructor<T> = new (...args: any[]) => T;

/**
 * A subclass of a typed aws-cdk-lib L1 that renders the property bag it is given, as given.
 *
 * A generated L1 renders `cfnProperties` through its converter after the tokens are resolved, and the converter reads
 * camelCase names at every level: a PascalCase body would lose its members or fail validation, and a member the
 * installed aws-cdk-lib does not model (a v3 DataSet's `DataPrepConfiguration`) would be dropped. The subclass keeps
 * the typed constructor, fields and attributes, so `cfn` stays a `CfnDataSet`, and replaces only what is rendered.
 * Internal: not exported from the package index.
 */
export function rawPropertiesClass<T extends Constructor<CfnResource>>(
  Base: T,
): T & Constructor<RawPropertiesResource> {
  const RawPropertiesL1 = class extends Base implements RawPropertiesResource {
    private raw: { [key: string]: unknown } | undefined;

    public _setRawProperties(properties: { [key: string]: unknown }): void {
      this.raw = properties;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated L1 signature
    protected get cfnProperties(): { [key: string]: any } {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated L1 signature
      return this.raw ?? (super.cfnProperties as { [key: string]: any });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated L1 signature
    protected renderProperties(props: { [key: string]: any }): { [key: string]: any } {
      return this.raw ? props : super.renderProperties(props);
    }
  };
  return RawPropertiesL1;
}
