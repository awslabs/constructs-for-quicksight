// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '../../constructs/resource';
import { asArray, asRecord } from '../layout/grid';
import { pointer } from '../pointer';
import type { RuleContext } from '../types';

export const DECLARATION_KINDS = [
  'StringParameterDeclaration',
  'DateTimeParameterDeclaration',
  'DecimalParameterDeclaration',
  'IntegerParameterDeclaration',
] as const;

/**
 * Declared parameter names with the pointer of each Name; the first declaration of a name wins. A declaration with no
 * typed member contributes nothing.
 */
export function declaredParameterNames(definition: {
  [key: string]: unknown;
}): Map<string, string> {
  const out = new Map<string, string>();
  asArray(definition.ParameterDeclarations).forEach((decl, i) => {
    const declaration = asRecord(decl);
    if (!declaration) return;
    for (const kind of DECLARATION_KINDS) {
      const name = asRecord(declaration[kind])?.Name;
      if (typeof name === 'string' && !out.has(name)) {
        out.set(name, pointer('ParameterDeclarations', i, kind, 'Name'));
      }
    }
  });
  return out;
}

/** The members through which a control, a filter, an action or a range bound names a parameter. */
export const PARAMETER_KEYS = [
  'SourceParameterName',
  'ParameterName',
  'DestinationParameterName',
  'Parameter',
] as const;

/**
 * The names of parameters a dataset reads through a non-empty `MappedDataSetParameters` list on their declaration. The
 * parameter is read by the dataset, so nothing else in the definition needs to name it.
 */
export function mappedParameterNames(definition: { [key: string]: unknown }): Set<string> {
  const out = new Set<string>();
  for (const decl of asArray(definition.ParameterDeclarations)) {
    const declaration = asRecord(decl);
    if (!declaration) continue;
    for (const kind of DECLARATION_KINDS) {
      const body = asRecord(declaration[kind]);
      if (typeof body?.Name === 'string' && asArray(body.MappedDataSetParameters).length > 0) {
        out.add(body.Name);
      }
    }
  }
  return out;
}

/**
 * Every FilterId declared under FilterGroups[].Filters[], with the pointer of the FilterId. A filter wrapper is read by
 * its members in order and the first member whose body carries a string FilterId is the declaration, so a wrapper whose
 * first member is undefined, or that holds two members, still declares its id.
 */
export function declaredFilterIds(definition: { [key: string]: unknown }): Map<string, string> {
  const out = new Map<string, string>();
  asArray(definition.FilterGroups).forEach((group, g) => {
    asArray(asRecord(group)?.Filters).forEach((filter, i) => {
      for (const [kind, body] of Object.entries(asRecord(filter) ?? {})) {
        const filterId = asRecord(body)?.FilterId;
        if (typeof filterId !== 'string') continue;
        if (!out.has(filterId)) {
          out.set(filterId, pointer('FilterGroups', g, 'Filters', i, kind, 'FilterId'));
        }
        break;
      }
    });
  });
  return out;
}

/**
 * True for the two resource kinds that carry ParameterDeclarations; every parameter rule returns no finding for any other.
 * A DataSet declares its parameters under DatasetParameters instead, and a `${name}` its transforms read against them is
 * checked by CFQ-EXPR-021, which keeps the undeclared-parameter finding on a DataSet.
 */
export function declaresParameters(ctx: RuleContext): boolean {
  return ctx.resourceType === ResourceType.DASHBOARD || ctx.resourceType === ResourceType.ANALYSIS;
}
