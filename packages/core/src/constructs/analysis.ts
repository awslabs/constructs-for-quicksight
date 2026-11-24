// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import type { AnalysisDefinition } from '../generated';
import {
  DefinitionResource,
  gatherDeclarations,
  SELF_URL_PLACEHOLDER,
} from './definition-resource';
import type { DefinitionResourceProps, RawDeclaration } from './definition-resource';
import { CliOperation, ResourceType } from './resource';
import { applyApiShape } from './serialize';

export interface AnalysisProps extends DefinitionResourceProps {
  /** Its `dataSetIdentifierDeclarations`, when present, are gathered into the base's declarations at construction; see DefinitionResource. */
  readonly definition: AnalysisDefinition;
}

export class Analysis extends DefinitionResource {
  private readonly definition: AnalysisDefinition;

  constructor(scope: Construct, id: string, props: AnalysisProps) {
    // One public struct array to the base: props.dataSets plus the definition's own declarations no entry names.
    super(
      scope,
      id,
      ResourceType.ANALYSIS,
      props,
      gatherDeclarations(
        scope,
        id,
        props,
        props.definition as { dataSetIdentifierDeclarations?: RawDeclaration[] },
      ),
    );
    // A copy, so a definition changed after the construction checks ran changes nothing that is rendered.
    this.definition = this._snapshot('definition', props.definition) as AnalysisDefinition;
    // No public page documents an analysis console URL, so the resource has none to put where `${dashboard_self_url}` stands, and
    // a dashboard URL built from the analysis id would be a wrong link: the token is refused here, by name, in the definition and
    // in a `placeholders` value (the substitution is one pass and never scans a replacement, so a value that carries the token
    // would write it as it stands), and the node leaves the tree. The remedy is a token of the user's own in `placeholders`.
    try {
      if (JSON.stringify(this._rawDefinition()).includes(SELF_URL_PLACEHOLDER)) {
        throw new Error(
          `${this.node.path}: the definition carries ${SELF_URL_PLACEHOLDER}, which an Analysis cannot substitute: no public page gives an analysis console URL; remove it, or write a token of your own and give its value in placeholders`,
        );
      }
      for (const [key, value] of Object.entries(props.placeholders ?? {})) {
        if (JSON.stringify(value).includes(SELF_URL_PLACEHOLDER)) {
          throw new Error(
            `${this.node.path}: the value of placeholder ${key} carries ${SELF_URL_PLACEHOLDER}, which an Analysis cannot substitute: no public page gives an analysis console URL; remove it from the value`,
          );
        }
      }
    } catch (error) {
      this._refuse(error);
    }
    // A placeholders key that sits in a declaration's arn, then the definition's own declarations against the bindings, then (as
    // the last statement, the abstract base does not end with it) the foreign-app check.
    this._refuseUnreachablePlaceholders();
    this._refuseBadDeclarations();
    this._assertSameAppOrRefuse();
  }

  protected arnKind(): string {
    return 'analysis';
  }

  protected idFieldName(): string {
    return 'AnalysisId';
  }

  /** @internal The definition struct as given. */
  protected _rawDefinition(): { [key: string]: unknown } {
    return { ...this.definition } as { [key: string]: unknown };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    // The API-side pass of the generated tables: the identity today, and a future AnalysisResource row takes effect with no
    // change here. CloudFormation spells the same members unshaped (cfnProperties).
    return applyApiShape(this._commonBody(operation), 'Analysis');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    return this._commonBody(CliOperation.CREATE);
  }
}
