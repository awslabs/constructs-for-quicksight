// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Model, TypeRef } from './generate-model';
import { RESERVED_WORDS, typeNameProblems } from './naming';

const CAMEL = /^[a-z][A-Za-z0-9]*$/;
const THREE_CAPS = /[A-Z]{3}/;
const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;
const JAVA_GETTER = /^get[A-Z]/;
const FORBIDDEN_MEMBERS = new Set(['build', 'equals', 'hashcode']); // JSII5016, compared in lower case
const KINDS = new Set(['string', 'number', 'boolean', 'json', 'struct', 'enum', 'array', 'map']);

function referenced(t: TypeRef): { kind: 'struct' | 'enum'; name: string }[] {
  switch (t.kind) {
    case 'struct':
    case 'enum':
      return [{ kind: t.kind, name: t.name }];
    case 'array':
      return referenced(t.items);
    case 'map':
      return referenced(t.values);
    default:
      return [];
  }
}

function kinds(t: TypeRef): string[] {
  const own = [t.kind as string];
  if (t.kind === 'array') return [...own, ...kinds(t.items)];
  if (t.kind === 'map') return [...own, ...kinds(t.values)];
  return own;
}

/** Every jsii naming rule the generated code must satisfy, as a list of violations (empty = compliant). */
export function complianceViolations(model: Model): string[] {
  const out: string[] = [];
  const structNames = new Set(model.structs.map((s) => s.name));
  const enumNames = new Set(model.enums.map((e) => e.name));

  // One pass per name: a name in both sets is reported once as "both a struct and an enum".
  for (const name of new Set([...structNames, ...enumNames])) {
    for (const problem of typeNameProblems(name)) out.push(`jsii: ${name}: type name ${problem}`);
    if (structNames.has(name) && enumNames.has(name)) {
      out.push(`jsii: ${name}: both a struct and an enum`);
    }
  }

  for (const s of model.structs) {
    for (const m of s.members) {
      const at = `${s.name}.${m.name}`;
      if (m.name === 'constructor') out.push(`jsii: ${at}: member named constructor`);
      else if (FORBIDDEN_MEMBERS.has(m.name.toLowerCase())) {
        out.push(`jsii: ${at}: member named build, equals or hashCode`);
      } else if (RESERVED_WORDS.has(m.name))
        out.push(`jsii: ${at}: member is a jsii reserved word`);
      else if (JAVA_GETTER.test(m.name)) out.push(`jsii: ${at}: member looks like a Java getter`);
      else if (!CAMEL.test(m.name) || THREE_CAPS.test(m.name)) {
        out.push(`jsii: ${at}: member is not strict camelCase`);
      }
      for (const k of kinds(m.type)) {
        if (!KINDS.has(k)) out.push(`jsii: ${at}: unsupported type kind ${k}`);
      }
      // A JSON document is a member type only: the loader accepts an entry of overrides.json `json` for the path of array items or a
      // map value, and the builder refuses that node and says that no entry can make it a document, so no loaded schema produces
      // one. A model that holds one anyway is refused here, with the member named, as emitValidators and the document tables of
      // names.ts refuse it.
      if (kinds(m.type).slice(1).includes('json')) {
        out.push(
          `jsii: ${at}: a JSON document is a member type only, not array items or a map value`,
        );
      }
      for (const r of referenced(m.type)) {
        const known = r.kind === 'struct' ? structNames.has(r.name) : enumNames.has(r.name);
        if (!known) out.push(`jsii: ${at}: refers to unknown type ${r.name}`);
      }
    }
  }

  for (const e of model.enums) {
    const seen = new Set<string>();
    for (const m of e.members) {
      if (!UPPER_SNAKE.test(m.name))
        out.push(`jsii: ${e.name}.${m.name}: enum member is not UPPER_SNAKE`);
      if (seen.has(m.name)) out.push(`jsii: ${e.name}.${m.name}: duplicate enum member`);
      seen.add(m.name);
    }
  }
  return out;
}

export function checkCompliance(model: Model): void {
  const violations = complianceViolations(model);
  if (violations.length > 0) {
    throw new Error(`generated model violates jsii naming rules:\n${violations.join('\n')}`);
  }
}
