// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any -- a dataset definition is the request body, an open map */
import { ResourceType } from '../../constructs/resource';
import { BinaryOp, BinaryOperator, Expressions, Field, Keyword, UnaryOp } from '../../expr';
import type { Expr } from '../../expr';
import { escapeName } from '../../expr/tokens';
import { keywordBracesHint } from '../../expr/validator';
import { type RuleFinding, RuleSeverity } from '../../types';
import { pointer } from '../pointer';
import { quoted } from '../quote';
import type { IRule } from '../types';
import {
  type Col,
  LogicalWalk,
  type Output,
  type Problem,
  hasKey,
  isObject,
  lookupPhysical,
  mergeProblems,
  refsOf,
} from './logical-tables';

const f = (path: string, message: string): RuleFinding => ({
  ruleId: 'CFQ-DATASET-006',
  severity: RuleSeverity.ERROR,
  path,
  message,
});
const names = (columns: Col[], path: string) => columns.map((c) => quoted(c.name, path)).join(', ');

/** A problem of the definition as a finding message, each raw value quoted at the path of the finding that carries it. */
function problemText(p: Problem, path: string): string {
  const value = quoted(p.value, path);
  switch (p.kind) {
    case 'logicalKey':
      return `'${value}' is not a LogicalTableMap key`;
    case 'physicalKey':
      return `'${value}' is not a PhysicalTableMap key`;
    case 'physicalKind':
      return `physical table '${value}' names no RelationalTable, CustomSql or S3Source`;
    case 'cycle':
      return `logical table '${value}' is part of a join cycle`;
    case 'noSource':
      return `logical table '${value}' Source names no PhysicalTableId, JoinInstruction or DataSetArn`;
    case 'badEntry':
      return `logical table '${quoted(p.tableId, path)}' is not an object`;
  }
}

/**
 * A pair `{a} = {b}` is a join key pair when `a` is an output of one operand and `b` of the other, in either order. A pair that
 * reads two names both operands output cannot be assigned to a side. The same name on both sides (`{k} = {k}`) is the ordinary
 * key of a join on a shared column.
 */
function keyPair(left: Col[], right: Col[], a: string, b: string) {
  const find = (cols: Col[], name: string) => cols.find((c) => c.name === name);
  const aLeft = find(left, a);
  const bRight = find(right, b);
  const straight = aLeft && bRight ? { left: aLeft, right: bRight } : undefined;
  if (a === b) return { straight, crossed: undefined };
  const aRight = find(right, a);
  const bLeft = find(left, b);
  const crossed = aRight && bLeft ? { left: bLeft, right: aRight } : undefined;
  return { straight, crossed };
}

/**
 * An ON clause read as an expression: its tree when it parses, else the finding text for what stops it. An empty clause or one that
 * is not a string is left to the schema rule.
 */
function parseOnClause(onClause: unknown, path: string): { tree?: Expr; syntax?: string } {
  if (typeof onClause !== 'string' || onClause.length === 0) return {};
  const parsed = Expressions.parseWithDiagnostics(onClause);
  const first = parsed.errors[0];
  if (first === undefined) return { tree: parsed.expr };
  return {
    syntax: `ON clause does not parse: ${quoted(first.message, path)} (at position ${first.position} of the expression text)`,
  };
}

/**
 * The key pairs of a parsed ON clause, in the order the text writes them: each `=` whose two operands are both fields, reached
 * from the root through AND only. A pair under OR, NOT, a call or another comparison is a condition the join applies, not a key.
 * Parentheses, comments and white space between the parts are the parser's, so none hides a pair. An explicit stack keeps a long
 * chain of AND off the call stack.
 */
function keyPairs(clause: Expr | undefined): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const stack: Expr[] = clause === undefined ? [] : [clause];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (!(node instanceof BinaryOp)) continue;
    if (node.op === BinaryOperator.AND) {
      stack.push(node.right, node.left); // the left side comes off first, so the pairs keep the text's order
    } else if (
      node.op === BinaryOperator.EQ &&
      node.left instanceof Field &&
      node.right instanceof Field
    ) {
      out.push([node.left.name, node.right.name]);
    }
  }
  return out;
}

/**
 * The keywords that stand as operands of a parsed ON clause, in the order the text writes them: a Keyword reached from the root
 * through operators (AND, OR, NOT, a comparison, arithmetic, a minus sign), the root itself included. A keyword is no column, and the
 * key pairs and the braced reads of this rule look at fields and braces only, so a text such as `{o_id} = month` (the keyword MONTH
 * now, a field at 1.0.0, when the pair was judged) would pass without a word. The arguments of a call are not read: a keyword may
 * stand in one, as the level, the period or the comparison mode of a function.
 */
function keywordOperands(clause: Expr | undefined): Keyword[] {
  const out: Keyword[] = [];
  const stack: Expr[] = clause === undefined ? [] : [clause];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node instanceof Keyword) {
      out.push(node);
    } else if (node instanceof BinaryOp) {
      stack.push(node.right, node.left); // the left side comes off first, so the keywords keep the text's order
    } else if (node instanceof UnaryOp) {
      stack.push(node.x);
    }
  }
  return out;
}

const hasCycle = (...outputs: Output[]) =>
  outputs.some((o) => o.problems.some((p) => p.kind === 'cycle'));

export const CFQ_DATASET_006: IRule = {
  id: 'CFQ-DATASET-006',
  severity: RuleSeverity.ERROR,
  summary:
    'Join operands and physical sources name existing tables; the ON clause parses as an expression; ON-clause columns are outputs of an operand, and no operand is a keyword; join key types agree (a STRING left key against an INTEGER right key is the one mismatch the service accepted, measured (MEAS-5)).',
  check: (ctx) => {
    const tables = ctx.definition.LogicalTableMap;
    if (ctx.resourceType !== ResourceType.DATA_SET || !isObject(tables)) return [];
    const out: RuleFinding[] = [];
    const physicalKeys = Object.keys(
      isObject(ctx.definition.PhysicalTableMap) ? ctx.definition.PhysicalTableMap : {},
    )
      .sort()
      .join(', ');
    const logicalKeys = Object.keys(tables).sort().join(', ');
    // One walk serves every join: a table is computed once however many joins reach it. A result that holds a cycle names the
    // table the walk entered by, so a join that meets one is walked again on its own.
    const shared = new LogicalWalk(ctx.definition);
    for (const [tableId, table] of Object.entries(tables as { [key: string]: any })) {
      const tablePath = pointer('LogicalTableMap', tableId);
      if (!isObject(table)) {
        out.push(f(tablePath, 'logical table entry is not an object'));
        continue;
      }
      const src = isObject(table.Source) ? table.Source : {};
      const base = tablePath + pointer('Source');
      if (src.PhysicalTableId !== undefined) {
        const path = base + pointer('PhysicalTableId');
        const found = lookupPhysical(ctx.definition, src.PhysicalTableId);
        if (found.status === 'missing') {
          out.push(
            f(
              path,
              `'${quoted(src.PhysicalTableId, path)}' is not a PhysicalTableMap key (keys: ${physicalKeys})`,
            ),
          );
        } else if (found.status === 'unrecognised') {
          out.push(
            f(
              path,
              problemText({ kind: 'physicalKind', tableId, value: src.PhysicalTableId }, path),
            ),
          );
        }
      } else if (!isObject(src.JoinInstruction) && src.DataSetArn === undefined) {
        out.push(f(base, problemText({ kind: 'noSource', tableId, value: tableId }, base)));
      }
      const join = src.JoinInstruction;
      if (!isObject(join)) continue;
      let operandMissing = false;
      for (const side of ['LeftOperand', 'RightOperand'] as const) {
        if (!hasKey(tables, join[side])) {
          const path = base + pointer('JoinInstruction', side);
          out.push(
            f(
              path,
              `join operand '${quoted(join[side], path)}' is not a LogicalTableMap key (keys: ${logicalKeys})`,
            ),
          );
          operandMissing = true;
        }
      }
      // The ON clause is an expression. One the parser refuses is reported whatever else is known about the join, and none of its
      // reads or pairs is judged: the service refuses it at CreateDataSet, and no defect of the text says which names it meant.
      const onPath = base + pointer('JoinInstruction', 'OnClause');
      const on = parseOnClause(join.OnClause, onPath);
      if (on.syntax !== undefined) out.push(f(onPath, on.syntax));
      if (operandMissing) continue;
      let left = shared.output(join.LeftOperand);
      let right = shared.output(join.RightOperand);
      if (hasCycle(left, right)) {
        const own = new LogicalWalk(ctx.definition);
        left = own.output(join.LeftOperand);
        right = own.output(join.RightOperand);
      }
      // An operand with a defect of the definition is reported, and the ON clause is not judged against the partial set it
      // leaves. An operand that reads another dataset has unknown columns, which is no defect: the ON clause is not judged
      // against them either, and nothing is reported.
      const joinPath = base + pointer('JoinInstruction');
      const problems = [
        ...new Set(
          mergeProblems(left.problems, right.problems).map((p) => problemText(p, joinPath)),
        ),
      ];
      if (problems.length > 0) {
        for (const problem of problems) out.push(f(joinPath, problem));
        continue;
      }
      if (left.unknown || right.unknown || on.syntax !== undefined) continue;
      const onClause: string = typeof join.OnClause === 'string' ? join.OnClause : '';
      const described = `left '${quoted(join.LeftOperand, onPath)}': ${names(left.columns, onPath)}; right '${quoted(join.RightOperand, onPath)}': ${names(right.columns, onPath)}`;
      const outputs = new Set([...left.columns, ...right.columns].map((c) => c.name));
      for (const ref of refsOf(onClause)) {
        if (!outputs.has(ref)) {
          out.push(
            f(
              onPath,
              `ON clause reads {${quoted(escapeName(ref), onPath)}}, which neither operand outputs (${described})`,
            ),
          );
        }
      }
      // A keyword is no column: it takes no part in a key pair and no braces hold it, so each keyword that stands as an operand is
      // reported once, with the braces hint of CFQ-EXPR-014 (the operand's own column of that name when it has one).
      const operandColumns = [...left.columns, ...right.columns];
      const reported = new Set<string>();
      for (const keyword of keywordOperands(on.tree)) {
        if (reported.has(keyword.word)) continue;
        reported.add(keyword.word);
        out.push(
          f(
            onPath,
            `ON clause reads the keyword ${quoted(keyword.word, onPath)} where a column belongs ${quoted(keywordBracesHint(keyword, operandColumns), onPath)}`,
          ),
        );
      }
      // The type check reads key pairs only: an `=` of two fields under AND. An inequality, a function call or a condition under OR
      // has no key pair.
      for (const [a, b] of keyPairs(on.tree)) {
        const { straight, crossed } = keyPair(left.columns, right.columns, a, b);
        if (straight && crossed) {
          out.push(
            f(
              onPath,
              `join key pair {${quoted(escapeName(a), onPath)}} = {${quoted(escapeName(b), onPath)}} is ambiguous: both operands output both names`,
            ),
          );
          continue;
        }
        const keys = straight ?? crossed;
        if (!keys) continue;
        const lt = keys.left.type;
        const rt = keys.right.type;
        // As measured (MEAS-5), a LogicalTableMap join accepts a STRING left key against an INTEGER right key; no other mismatched pair was measured.
        if (lt && rt && lt !== rt && !(lt === 'STRING' && rt === 'INTEGER')) {
          out.push(
            f(
              onPath,
              `join key types differ: left {${quoted(escapeName(keys.left.name), onPath)}} is ${lt}, right {${quoted(escapeName(keys.right.name), onPath)}} is ${rt}`,
            ),
          );
        }
      }
    }
    return out;
  },
};
