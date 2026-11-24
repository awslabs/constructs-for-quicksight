#!/usr/bin/env node
// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Writes docs/rules.md from RuleEngine.standard() plus the rows for the ids that are not IRules: the DataPrep
// simulator's rules (DataPrepChecks.DATAPREP_RULE_ROWS), the DataSource construct's synthesis findings
// (DataSource.SYNTH_RULE_ROWS) and the definition resources' own finding (DefinitionResource.SYNTH_RULE_ROWS).
// Run through `yarn gen:rules-table` after `yarn build`.
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { DataPrepChecks, DataSource, DefinitionResource, RuleEngine } = require('../lib');
const { RulesDoc } = require('../lib/rules/table');

const pkg = join(__dirname, '..');
const out = join(pkg, '..', '..', 'docs', 'rules.md');
// The three extra-row statics, in this order, so CFQ-DATASET-009 stays the last row; the default testDir is
// used (the real test/rules directory).
const extraRows = [
  ...DataPrepChecks.DATAPREP_RULE_ROWS,
  ...DataSource.SYNTH_RULE_ROWS,
  ...DefinitionResource.SYNTH_RULE_ROWS,
];
const rules = RuleEngine.standard().rules;
writeFileSync(out, RulesDoc.render(rules, undefined, extraRows));
process.stdout.write(
  `rules-table: wrote ${out} (${rules.length} rules, ${extraRows.length} extra rows)\n`,
);
