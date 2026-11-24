// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  DescribeAnalysisDefinitionCommand,
  DescribeDashboardDefinitionCommand,
  DescribeDataSetCommand,
  QuickSightClient,
} from '@aws-sdk/client-quicksight';
import { refuse } from '../errors';
import type { Described, ImportKind } from './emit';

export const IMPORT_KINDS: readonly ImportKind[] = ['dashboard', 'analysis', 'data-set'];

export async function describeDefinition(
  client: QuickSightClient,
  accountId: string,
  kind: ImportKind,
  id: string,
): Promise<Described> {
  const where = `${kind} ${id}`;
  try {
    if (kind === 'dashboard') {
      const out = await client.send(
        new DescribeDashboardDefinitionCommand({ AwsAccountId: accountId, DashboardId: id }),
      );
      if (!out.Definition) refuse(`${where}: response has no Definition`);
      return {
        kind,
        id,
        name: out.Name ?? id,
        themeArn: out.ThemeArn,
        definition: out.Definition as unknown as Record<string, unknown>,
      };
    }
    if (kind === 'analysis') {
      const out = await client.send(
        new DescribeAnalysisDefinitionCommand({ AwsAccountId: accountId, AnalysisId: id }),
      );
      if (!out.Definition) refuse(`${where}: response has no Definition`);
      return {
        kind,
        id,
        name: out.Name ?? id,
        themeArn: out.ThemeArn,
        definition: out.Definition as unknown as Record<string, unknown>,
      };
    }
    const out = await client.send(
      new DescribeDataSetCommand({ AwsAccountId: accountId, DataSetId: id }),
    );
    if (!out.DataSet) refuse(`${where}: response has no DataSet`);
    const { Name, ...body } = out.DataSet as unknown as Record<string, unknown> & {
      Name?: string;
    };
    return { kind, id, name: Name ?? id, definition: body };
  } catch (err) {
    const e = err as Error;
    if (e.name === 'CliExitError') throw err;
    return refuse(`${where}: ${e.name}: ${e.message}`);
  }
}
