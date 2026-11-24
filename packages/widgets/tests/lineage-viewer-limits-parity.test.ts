// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import { LINEAGE_LIMITS, LINEAGE_PAGE, inlineScripts } from '../src';

const script = () => inlineScripts(fs.readFileSync(LINEAGE_PAGE, 'utf8'))[0];

const L = LINEAGE_LIMITS;
const literals: [string, RegExp][] = [
  ['maxJson', new RegExp(`var MAX_JSON = ${L.maxJson};`)],
  ['maxLanes', new RegExp(`MAX_LANES = ${L.maxLanes}[,;]`)],
  ['maxStepsPerLane', new RegExp(`MAX_STEPS_PER_LANE = ${L.maxStepsPerLane}[,;]`)],
  ['maxSteps', new RegExp(`MAX_STEPS = ${L.maxSteps}[,;]`)],
  ['maxDashboards', new RegExp(`MAX_DASHBOARDS = ${L.maxDashboards}[,;]`)],
  ['maxTopics', new RegExp(`MAX_TOPICS = ${L.maxTopics}[,;]`)],
  ['maxTopicDatasets', new RegExp(`MAX_TOPIC_DATASETS = ${L.maxTopicDatasets}[,;]`)],
];

describe("the lineage page's caps equal LINEAGE_LIMITS", () => {
  test.each(literals)('%s is the page literal', (_name, pattern) => {
    expect(script()).toMatch(pattern);
  });

  test.each(literals)('control: %s fails on a one-digit edit of the page', (_name, pattern) => {
    const edited = script().replace(
      /(MAX_[A-Z_]+ = )(\d+)/g,
      (_m, head, n) => head + (Number(n) + 1),
    );
    expect(edited).not.toMatch(pattern);
  });

  test('the package constant has the seven numbers and no more', () => {
    expect(Object.keys(L).sort()).toEqual([
      'maxDashboards',
      'maxJson',
      'maxLanes',
      'maxSteps',
      'maxStepsPerLane',
      'maxTopicDatasets',
      'maxTopics',
    ]);
  });
});
