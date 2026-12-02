// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { atLeast, lowestVersion, type Version } from '../src/version-spec';

function version(major: number, minor: number, patch: number, prerelease = false): Version {
  return { major, minor, patch, prerelease };
}

describe('lowestVersion', () => {
  test.each([
    ['2.170.0', version(2, 170, 0)],
    ['^2.170.0', version(2, 170, 0)],
    ['~2.170.1', version(2, 170, 1)],
    ['>=2.170.0', version(2, 170, 0)],
    ['>= 2.170.0', version(2, 170, 0)],
    ['=2.170.0', version(2, 170, 0)],
    ['v2.170.0', version(2, 170, 0)],
    [' ^2.170.0 ', version(2, 170, 0)],
    ['^10', version(10, 0, 0)],
    ['^10.5', version(10, 5, 0)],
    ['10', version(10, 0, 0)],
    ['^2.278.0-rc.1', version(2, 278, 0, true)],
    ['2.278.0+build.5', version(2, 278, 0)],
    ['2.278.0-rc.1+build.5', version(2, 278, 0, true)],
  ])('reads %j', (spec, expected) => {
    expect(lowestVersion(spec)).toEqual(expected);
  });

  test.each([
    '',
    ' ',
    'latest',
    '*',
    'x',
    '2.x',
    '2.*',
    '^2.x',
    'workspace:*',
    'workspace:^2.278.0',
    'file:../lib',
    'git+https://example.com/a.git',
    'https://example.com/a-2.278.0.tgz',
    'npm:aws-cdk-lib@2.278.0',
    '>2.0.0',
    '<3.0.0',
    '>=2.0.0 <3.0.0',
    '^2.0.0 || ^3.0.0',
    '2.0.0 - 3.0.0',
    '~>2.0.0',
    '^',
    '^v',
    '1.2.3.4',
  ])('does not read %j', (spec) => {
    expect(lowestVersion(spec)).toBeUndefined();
  });
});

describe('atLeast', () => {
  const floor = version(2, 278, 0);

  test.each([
    [version(2, 278, 0), true],
    [version(2, 278, 1), true],
    [version(2, 279, 0), true],
    [version(3, 0, 0), true],
    [version(2, 278, 1, true), true],
    [version(2, 277, 999), false],
    [version(1, 999, 999), false],
    [version(2, 278, 0, true), false],
  ])('compares %j with 2.278.0', (candidate, expected) => {
    expect(atLeast(candidate, floor)).toBe(expected);
  });
});
