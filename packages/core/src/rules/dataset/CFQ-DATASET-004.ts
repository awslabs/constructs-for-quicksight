// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { datasetPlaceholders } from '../../constructs/arn';
import { RuleFinding, RuleSeverity } from '../../types';
import { quoted } from '../quote';
import { IRule } from '../types';
import { walk } from '../walk';
import { quotedName } from './scopes';

export const CFQ_DATASET_004: IRule = {
  id: 'CFQ-DATASET-004',
  severity: RuleSeverity.ERROR,
  summary:
    "Every ${cfq:dataset:<identifier>} placeholder left in the definition names a known dataset (ctx.knownDatasetIdentifiers, else a key of datasetSchemas: filled at synth from the resource's declarations and bound parents, detached from the manifest entry's datasets map or the caller's list); one no resolver can fill is an error, and so is text that starts a placeholder and has no closing brace.",
  check: (ctx) => {
    // The known set is ctx.knownDatasetIdentifiers (the identifiers the resource binds, whether or not a schema is
    // known for each, so an identifier left out of datasetSchemas as unknown, a dataSetArn binding included, is still
    // known), else the keys of datasetSchemas when the member is undefined. A resolvable placeholder is not a finding,
    // and an absent map is the empty known set, the same as an empty one, so a DataSet entry with no `datasets` map is
    // judged, never skipped.
    const known = new Set(ctx.knownDatasetIdentifiers ?? Object.keys(ctx.datasetSchemas ?? {}));
    const out: RuleFinding[] = [];
    walk(ctx.definition, (value, path) => {
      if (typeof value !== 'string') return;
      // A placeholder is `${cfq:dataset:<identifier>}`: the identifier is the
      // DataSetDeclaration.identifier, which the enclosing resource's manifest `datasets`
      // map binds to a resourceId or an arn; it is never required to equal a DataSet's
      // resourceId. It is not ARN-shaped on purpose, so the service would refuse it and this
      // rule must catch the unresolvable ones first.
      const { placeholders, unclosed } = datasetPlaceholders(value);
      for (const { whole, identifier } of placeholders) {
        if (known.has(identifier)) continue;
        const shown = quoted(whole, path);
        out.push({
          ruleId: 'CFQ-DATASET-004',
          severity: RuleSeverity.ERROR,
          path,
          message: `placeholder ${shown} names dataset ${quotedName(identifier, path)}, which no declaration of this resource binds and no supplied datasetSchemas key names, so no resolver can fill it`,
        });
      }
      // Text that starts a placeholder and has no closing brace is no placeholder a resolver
      // can fill, and every rendering refuses it, so it is reported here first, at its path.
      if (unclosed !== undefined) {
        out.push({
          ruleId: 'CFQ-DATASET-004',
          severity: RuleSeverity.ERROR,
          path,
          message: `text ${quoted(value.slice(unclosed), path)} starts a dataset placeholder with no closing brace, so no resolver can fill it`,
        });
      }
    });
    return out;
  },
};
