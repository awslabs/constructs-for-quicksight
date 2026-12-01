// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Call, Expr, Expressions, Field, FunctionCatalog, Param, Raw, UnknownCall } from '../expr';
import { ExpressionTokens, maskReferencesAndLiterals } from '../expr/tokens';
import { StepRefusal } from './refusal';
import { StepContext } from './step-context';

/**
 * The two catalog categories whose functions are not row-level: `aggregate` and
 * `table calculations`. The other five categories are scalar.
 */
const AGGREGATE_CATEGORIES = new Set(['aggregate', 'table calculations']);

/**
 * The aggregate and table-calculation names, read by ENUMERATING `FunctionCatalog.FUNCTIONS`
 * (never a lookup by name into it), so the Raw-text pattern and the typed-tree check read one
 * source and cannot drift apart. Longest first, so a name that is another's prefix names itself.
 */
function aggregateNames(): string[] {
  return Object.values(FunctionCatalog.FUNCTIONS)
    .filter((spec) => AGGREGATE_CATEGORIES.has(spec.category))
    .map((spec) => spec.name)
    .sort((a, b) => b.length - a.length);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `\b<name>[ \t\r\n]*(` over every non-row-level catalog name, case-insensitive, for masked Raw text.
 * Of the spaces, only the four separators the tokenizer reads may stand between the name and its
 * parenthesis: any other space leaves a text that does not parse, and the parse finding is the one
 * to report. The masking pass blanks comments, so a call named inside a comment is not read.
 * The flag set is `i` only: a `g` flag would share `lastIndex` between calls to `exec` and make
 * `usesAggregation` depend on the order of earlier calls.
 */
export const DATAPREP_AGGREGATE_CALL = new RegExp(
  `\\b(${aggregateNames().map(escapeRegExp).join('|')})[ \\t\\r\\n]*\\(`,
  'i',
);

/** Visits the node, then every node below it, in constructor order. */
function walk(expr: Expr, visit: (e: Expr) => void): void {
  visit(expr);
  for (const child of expr.children()) {
    walk(child, visit);
  }
}

function unique(items: string[]): string[] {
  return Array.from(new Set(items));
}

/** Column names the expression reads, first occurrence first; Raw text is read through the tokenizer. */
export function fieldReferences(expr: Expr): string[] {
  const out: string[] = [];
  walk(expr, (e) => {
    if (e instanceof Field) {
      out.push(e.name);
    } else if (e instanceof Raw) {
      out.push(...ExpressionTokens.columnReferences(e.text));
    }
  });
  return unique(out);
}

/** Parameter names the expression reads, first occurrence first. */
export function parameterRefs(expr: Expr): string[] {
  const out: string[] = [];
  walk(expr, (e) => {
    if (e instanceof Param) {
      out.push(e.name);
    } else if (e instanceof Raw) {
      out.push(...ExpressionTokens.parameterReferences(e.text));
    }
  });
  return unique(out);
}

/**
 * Refuses an expression the type checker could not read, as a finding of the step and never as a thrown error out of a
 * simulation: Raw text that does not parse is `CFQ-EXPR-000` (the parser's own id, with the first diagnostic's message and
 * position), and a call to a name the catalog lacks, or to a catalog name with an argument count no arity admits, is
 * `CFQ-EXPR-010` (the UnknownCall rule), whether it sits in parsed Raw text or in a typed tree. Run before `infer`, which
 * would otherwise fold a parse failure into its own type refusal (`CFQ-DATAPREP-006`); the two classes keep
 * their own ids. `column` is the calculated column the expression belongs to, when it has one.
 */
export function refuseUnparsable(expr: Expr, ctx: StepContext, column?: string): void {
  const trees: Expr[] = [expr];
  walk(expr, (e) => {
    if (e instanceof Raw) {
      const parsed = Expressions.parseWithDiagnostics(e.text);
      if (parsed.errors.length > 0) {
        const first = parsed.errors[0];
        throw new StepRefusal(
          'CFQ-EXPR-000',
          ctx.step,
          `${first.message} (at position ${first.position} of the expression text)`,
          column,
        );
      }
      if (parsed.expr !== undefined) {
        trees.push(parsed.expr);
      }
    }
  });
  for (const tree of trees) {
    walk(tree, (e) => {
      if (e instanceof UnknownCall) {
        throw new StepRefusal(
          'CFQ-EXPR-010',
          ctx.step,
          e.arityError ?? `Function '${e.name}' is not supported`,
          column,
        );
      }
    });
  }
}

/**
 * The first aggregate or table-calculation function the expression calls, or undefined. Both arms
 * read the catalog: a Call through its entry's category, Raw text through the pattern built from
 * the same categories.
 */
export function usesAggregation(expr: Expr): string | undefined {
  let found: string | undefined;
  walk(expr, (e) => {
    if (found) {
      return;
    }
    if (e instanceof Call && AGGREGATE_CATEGORIES.has(e._entry.category)) {
      found = e._entry.name;
    } else if (e instanceof Raw) {
      const m = DATAPREP_AGGREGATE_CALL.exec(maskReferencesAndLiterals(e.text));
      if (m) {
        found = m[1];
      }
    }
  });
  return found;
}
