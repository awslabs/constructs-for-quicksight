// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { ResourceType } from '../constructs/resource';
import { ExprRules } from '../expr';
import { catalogSeverity } from '../expr/validator';
import { RuleSeverity } from '../types';
import type { RuleFinding, RunDefinitionOptions } from '../types';
import { validatorSourceOf } from './expr/provenance';
import { CORE_ID_PREFIX, RULE_ID, badRuleIdText } from './ids';
import { STANDARD_RULES, forwardsValidatorFindings } from './standard-rules';
import { quoted } from './quote';
import type { IRule, RuleContext, RulePlugin } from './types';

/** The ids ExpressionValidator makes: a rule that forwards one of its findings keeps the finding's own id. */
const VALIDATOR_IDS: ReadonlySet<string> = new Set(ExprRules.IDS);

/**
 * The registered standard rule objects. A rule counts as a core rule by being one of these objects, never by the text of its id:
 * a plugin or a hand-built rule that takes the id CFQ-EXPR-020 is not CFQ-EXPR-020 and forwards nothing.
 */
const STANDARD_RULE_OBJECTS: ReadonlySet<IRule> = new Set(STANDARD_RULES);

/** The most offending top-level keys the engine's refusal names; the rest are counted. */
const REFUSAL_KEY_LIMIT = 5;

/** The text of anything a rule threw: an Error's message, otherwise the thrown value as a string. */
function thrownText(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.message;
  try {
    return String(thrown);
  } catch {
    return 'a value that cannot be converted to text';
  }
}

/**
 * The severity to publish for a finding that said `said` where the rule or the catalog says `expected`: `expected`, except that
 * an ERROR stays an ERROR when `expected` is a WARNING. Anything `said` that is not a RuleSeverity never counts as stricter.
 */
function neverLowered(said: RuleSeverity, expected: RuleSeverity): RuleSeverity {
  return said === RuleSeverity.ERROR && expected === RuleSeverity.WARNING
    ? RuleSeverity.ERROR
    : expected;
}

export class RuleEngine {
  /** The engine's own refusal finding, emitted when a definition's top-level keys are not in the CloudFormation spelling. */
  public static readonly ENGINE_RULE_ID: string = 'CFQ-ENGINE-000';

  /** The standard rule set: every rule listed in standard-rules.ts, a new engine on every call. */
  public static standard(): RuleEngine {
    return new RuleEngine(STANDARD_RULES);
  }

  public readonly rules: IRule[];

  constructor(rules: IRule[]) {
    const seen = new Set<string>([RuleEngine.ENGINE_RULE_ID]);
    for (const rule of rules) {
      if (!RULE_ID.test(rule.id)) {
        throw new Error(badRuleIdText(rule.id));
      }
      if (seen.has(rule.id)) {
        throw new Error(
          rule.id === RuleEngine.ENGINE_RULE_ID
            ? `rule id ${rule.id} is reserved for the engine`
            : `rule id ${rule.id} is already registered`,
        );
      }
      seen.add(rule.id);
    }
    this.rules = [...rules];
  }

  /**
   * A new engine holding this engine's rules and the plugin's. A plugin rule uses its own vendor word (`ACME-LAYOUT-001`); the
   * `CFQ-` prefix belongs to core, so a plugin id that starts with it is refused (a later core release may ship that id and
   * would otherwise break the plugin's users). A duplicate id is refused as before.
   */
  public withPlugin(plugin: RulePlugin): RuleEngine {
    for (const rule of plugin.rules) {
      // The engine's own id keeps its own, more specific, refusal from the constructor.
      if (
        typeof rule.id === 'string' &&
        rule.id !== RuleEngine.ENGINE_RULE_ID &&
        rule.id.startsWith(CORE_ID_PREFIX)
      ) {
        throw new Error(
          `plugin rule id ${rule.id} starts with ${CORE_ID_PREFIX}, which is reserved to core; use your own vendor word (for example ACME-LAYOUT-001)`,
        );
      }
    }
    return new RuleEngine([...this.rules, ...plugin.rules]);
  }

  /**
   * The findings of every rule, in rule order. A definition with a top-level key that is not PascalCase is refused with the
   * engine's own finding and no rule runs; an empty definition is not refused. A rule that throws becomes one ERROR finding
   * and the other rules still run, whatever it threw; each finding carries its rule's own id and severity. Only the registered
   * standard rules CFQ-EXPR-020 and CFQ-EXPR-021 may report a validator finding (an id from CFQ-EXPR-000 to CFQ-EXPR-014). It
   * is reported either under the validator's id, or under the rule's own id with the validator id remembered (`ownIdFinding`);
   * either way its severity is the one `catalogSeverity` gives the validator id, and a finding that says another severity is
   * corrected and reported in one extra finding that names the id, the severity it came with and the catalog's. The engine never
   * lowers a severity: a finding that says ERROR where the rule or the catalog says WARNING is published as ERROR, and the extra
   * finding is then an ERROR whatever the rule. A rule that is
   * not one of those objects forwards nothing, whatever its id. Any other rule that names a core id, or another id or severity
   * than its own (a severity that is not a RuleSeverity included, an own-id WARNING that no validator id stands behind included),
   * gets its findings reported under its own and one extra finding that names the rule and the first value it returned, so a
   * rule bug is never relabeled in silence: a WARNING for a standard rule (a core bug blocks no deploy), an ERROR for any other
   * rule. The engine's own messages are capped and quoted like a rule's: the refusal names at most five keys and counts the rest.
   *
   * Finding paths: an expression finding carries a dotted path such as $.args[1]; a definition finding carries a slash pointer such as /Sheets/0.
   */
  public run(ctx: RuleContext): RuleFinding[] {
    const bad = Object.keys(ctx.definition ?? {}).filter((k) => !/^[A-Z]/.test(k));
    if (bad.length > 0) {
      const named = bad.slice(0, REFUSAL_KEY_LIMIT).map((k) => quoted(k, ''));
      const more = bad.length - named.length;
      const found = more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
      return [
        {
          ruleId: RuleEngine.ENGINE_RULE_ID,
          severity: RuleSeverity.ERROR,
          path: '',
          message: quoted(
            `definition keys are not in the CloudFormation spelling (found ${found}); rules read PascalCase keys only`,
            '',
          ),
        },
      ];
    }
    const out: RuleFinding[] = [];
    for (const rule of this.rules) {
      try {
        let disagreeing = 0;
        let first = '';
        let corrected = 0;
        let firstCorrected = '';
        // Findings that said ERROR where the rule or the catalog says WARNING: published as ERROR, never lowered.
        let kept = 0;
        const standard = STANDARD_RULE_OBJECTS.has(rule);
        const forwards = forwardsValidatorFindings(rule);
        for (const f of rule.check(ctx)) {
          if (forwards) {
            // A validator finding is reported under its own id, or under the rule's own id with the validator id remembered;
            // either way its severity is the catalog's for that validator id, never the one the finding says.
            const source = VALIDATOR_IDS.has(f.ruleId)
              ? f.ruleId
              : f.ruleId === rule.id
                ? validatorSourceOf(f)
                : undefined;
            if (source !== undefined && VALIDATOR_IDS.has(source)) {
              const expected = catalogSeverity(source);
              // A finding stricter than the catalog keeps its ERROR: the engine corrects a severity upward and never downward.
              const published = neverLowered(f.severity, expected);
              if (f.severity !== expected) {
                corrected += 1;
                if (published !== expected) kept += 1;
                if (firstCorrected === '') {
                  firstCorrected = `forwarded ${source} at ${String(f.severity)}; the catalog says ${expected}; reported at ${published}`;
                }
              }
              out.push({
                ruleId: f.ruleId,
                severity: published,
                path: f.path,
                message: quoted(f.message, f.path),
              });
              continue;
            }
          }
          // Any other finding is reported under its rule's id and severity; one that said otherwise is a rule bug and is reported.
          // A core id on a rule that does not forward is such a bug, a plugin's included.
          if (f.ruleId !== rule.id || f.severity !== rule.severity) {
            disagreeing += 1;
            if (first === '') first = `${String(f.ruleId).slice(0, 40)} at ${String(f.severity)}`;
          }
          const published = neverLowered(f.severity, rule.severity);
          if (published !== rule.severity) kept += 1;
          out.push({
            ruleId: rule.id,
            severity: published,
            path: f.path,
            message: quoted(f.message, f.path),
          });
        }
        // A standard rule's mislabeling is a core bug the user cannot fix: it is reported without blocking the deploy, unless the
        // mislabel would have lowered a severity, in which case the stricter one was published and the report is an ERROR too. A
        // rule that is not a standard rule is its author's to fix, and stays an ERROR.
        const extra = standard && kept === 0 ? RuleSeverity.WARNING : RuleSeverity.ERROR;
        if (disagreeing > 0) {
          out.push({
            ruleId: rule.id,
            severity: extra,
            path: '',
            message: quoted(
              `${rule.id} returned ${disagreeing} finding(s) with another id or severity than its own (${rule.severity}); first: ${first}; reported under its own, fix the rule`,
              '',
            ),
          });
        }
        if (corrected > 0) {
          out.push({
            ruleId: rule.id,
            severity: extra,
            path: '',
            message: quoted(
              `${rule.id} returned ${corrected} validator finding(s) at a severity other than the catalog's; first: ${firstCorrected}`,
              '',
            ),
          });
        }
      } catch (e) {
        out.push({
          ruleId: rule.id,
          severity: RuleSeverity.ERROR,
          path: '',
          message: quoted(`${rule.id} threw: ${thrownText(e)}`, ''),
        });
      }
    }
    return out;
  }

  /** The `cfq validate` and MCP `validate_definition` entry point: a detached definition with no construct and no app; `resourceId` is the caller's. */
  public runDefinition(
    resourceType: ResourceType,
    resourceId: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
    definition: { [key: string]: any },
    options: RunDefinitionOptions = {},
  ): RuleFinding[] {
    // The known set defaults to the keys of datasetSchemas: a caller that passes a schema for every binding is unchanged, and
    // one that leaves an unknown schema out of datasetSchemas names the identifier in knownDatasetIdentifiers.
    const known =
      options.knownDatasetIdentifiers ??
      (options.datasetSchemas === undefined ? undefined : Object.keys(options.datasetSchemas));
    return this.run({
      resourceType,
      resourceId,
      definition,
      schema: options.schema,
      datasetSchemas: options.datasetSchemas,
      knownDatasetIdentifiers: known,
    });
  }
}
