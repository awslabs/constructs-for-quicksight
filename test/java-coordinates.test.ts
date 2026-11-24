// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const GROUP_ID = 'software.amazon.constructsforquicksight';
const GROUP_PATH = GROUP_ID.replace(/\./g, '/');
const GROUP_RE = GROUP_ID.replace(/\./g, '\\.');

const read = (path: string): string => readFileSync(join(root, path), 'utf8');

/**
 * The retired Maven coordinate spellings: the bare `io.cfq` group id, the `io.cfq.core` and
 * `io.cfq.cdk` jsii Java packages, and the `io/cfq/` directory of a Maven repository layout. The
 * adapter's own `io.cfq.jpa` package is not a published coordinate and is not matched.
 */
const RETIRED = /io\.cfq(?![\w.])|io\.cfq\.(?:core|cdk)\b|java\/io\/cfq\//;

const retiredLines = (text: string): string[] =>
  text.split('\n').filter((line) => RETIRED.test(line));

/** Files that name a Maven coordinate of the published Java packages or of the adapter. */
const COORDINATE_FILES = [
  '.projenrc.ts',
  'packages/core/package.json',
  'packages/cdk/package.json',
  'adapters/java/cfq-jpa/pom.xml',
  'adapters/java/cfq-jpa/README.md',
  'smoke/java/pom.xml',
  'docs/install.md',
  'README.md',
  'RELEASE.md',
  '.gitlab-ci.yml',
];

const JPA_MAIN = 'adapters/java/cfq-jpa/src/main/java/io/cfq/jpa';
const JPA_TEST = 'adapters/java/cfq-jpa/src/test/java/io/cfq/jpa';
const IMPORTING_SOURCES = [
  `${JPA_MAIN}/CfqJpa.java`,
  `${JPA_MAIN}/JavaTypeMap.java`,
  `${JPA_MAIN}/TableSchemaJson.java`,
  `${JPA_TEST}/CfqJpaHibernateTest.java`,
  `${JPA_TEST}/CfqJpaMetamodelTest.java`,
  `${JPA_TEST}/JavaTypeMapTest.java`,
  `${JPA_TEST}/TableSchemaJsonTest.java`,
  'smoke/java/src/main/java/io/cfq/smoke/Smoke.java',
];

describe('retired coordinate detector', () => {
  test('flags every retired spelling (planted control)', () => {
    const planted = [
      '<groupId>io.cfq</groupId>',
      "javaPackage: 'io.cfq.core',",
      'import io.cfq.cdk.Thing;',
      'dist/java/io/cfq/cfq-core/1.0.0/',
      '`io.cfq:cfq-core`',
    ];
    for (const line of planted) expect(retiredLines(line)).toEqual([line]);
  });

  test('passes the new coordinate and the adapter package (planted control)', () => {
    const clean = [
      `<groupId>${GROUP_ID}</groupId>`,
      `javaPackage: '${GROUP_ID}.core',`,
      'package io.cfq.jpa;',
      `dist/java/${GROUP_PATH}/cfq-core/1.0.0/`,
    ];
    for (const line of clean) expect(retiredLines(line)).toEqual([]);
  });
});

describe('Java coordinates', () => {
  test('.projenrc.ts sets the group id and the Java packages of both jsii libraries', () => {
    const rc = read('.projenrc.ts');
    expect(rc.match(new RegExp(`mavenGroupId: '${GROUP_ID}'`, 'g'))).toHaveLength(2);
    expect(rc).toContain(`javaPackage: '${GROUP_ID}.core'`);
    expect(rc).toContain(`javaPackage: '${GROUP_ID}.cdk'`);
    expect(rc).toContain("mavenArtifactId: 'cfq-core'");
    expect(rc).toContain("mavenArtifactId: 'cfq-cdk'");
  });

  test.each([
    ['packages/core/package.json', 'core'],
    ['packages/cdk/package.json', 'cdk'],
  ])('%s carries the regenerated Java target', (file, name) => {
    const java = JSON.parse(read(file)).jsii.targets.java;
    expect(java).toEqual({
      package: `${GROUP_ID}.${name}`,
      maven: { groupId: GROUP_ID, artifactId: `cfq-${name}` },
    });
  });

  test('the adapter pom and the smoke pom depend on cfq-core under the new group id', () => {
    const dependency = new RegExp(
      `<dependency>\\s*<groupId>${GROUP_RE}</groupId>\\s*<artifactId>cfq-core</artifactId>`,
    );
    for (const file of ['adapters/java/cfq-jpa/pom.xml', 'smoke/java/pom.xml']) {
      expect(read(file)).toMatch(dependency);
    }
    const ownCoordinate = new RegExp(
      `<project[\\s\\S]*?<groupId>${GROUP_RE}</groupId>\\s*<artifactId>cfq-jpa</artifactId>`,
    );
    expect(read('adapters/java/cfq-jpa/pom.xml')).toMatch(ownCoordinate);
  });

  test('the adapter and the smoke program import the jsii Java packages from the new namespace', () => {
    for (const file of IMPORTING_SOURCES) {
      const text = read(file);
      expect({ file, retired: retiredLines(text) }).toEqual({ file, retired: [] });
      expect(text).toContain(`import ${GROUP_ID}.core.`);
    }
  });

  test('no retired coordinate remains in the manifests, poms, docs and the CI install step', () => {
    for (const file of COORDINATE_FILES) {
      expect({ file, retired: retiredLines(read(file)) }).toEqual({ file, retired: [] });
    }
  });

  test('the documented Maven layout and the CI install step use the new directory', () => {
    const jarDir = `packages/core/dist/java/${GROUP_PATH}/cfq-core/`;
    expect(read('docs/install.md')).toContain(`java/${GROUP_PATH}/cfq-core/1.0.0/`);
    expect(read('RELEASE.md')).toContain(`dist/java/${GROUP_PATH}/<artifact>/<version>/`);
    expect(read('.gitlab-ci.yml')).toContain(jarDir);
    expect(read('adapters/java/cfq-jpa/README.md')).toContain(jarDir);
  });

  test('the README and install guide name the new group id and packages', () => {
    for (const file of ['README.md', 'docs/install.md']) {
      const text = read(file);
      expect(text).toContain(`${GROUP_ID}:cfq-core`);
      expect(text).toContain(`${GROUP_ID}:cfq-cdk`);
      expect(text).toContain(`${GROUP_ID}.core`);
      expect(text).toContain(`${GROUP_ID}.cdk`);
    }
  });
});
