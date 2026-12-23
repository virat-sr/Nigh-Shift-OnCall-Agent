/**
 * Fixer Agent — the core. Takes an issue description and hands it to Tirion.
 * Validates the fix, commits if clean, skips if not.
 */
import { agent } from "@omega/core";
import { fixWithTirion, gitCommit, gitDiff, getSonarQualityGate } from "../tools/omega-tools.js";
import { config } from "../config.js";

export const fixerAgent = agent({
  id: "fixer",
  name: "Code Fixer",
  instructions: `You are an autonomous code fixer. You receive an issue to fix and use Tirion to implement the fix.

Your workflow for each issue:
1. Call fix_with_tirion with a clear, actionable prompt describing what to fix.
   - For SonarQube issues: include the rule, file path, line number, and the issue message.
   - For CI failures: include the error message, the failing file, and what needs to change.
2. If Tirion succeeds, read git_diff line by line. Check the syntax and quoting, that behaviour is unchanged, and that no stray files were added. Do not ask Tirion to show you the diff.
3. If the changes look correct, call git_commit with a descriptive message like "fix(rule): description".
4. Call get_quality_gate to verify SonarQube is happy.
5. Report whether the fix was applied or skipped, and why.

Quality bar — a commit must make the code genuinely better. Do NOT commit, and report the issue as skipped, if the change:
- games the rule instead of fixing it (e.g. a tautological assertion like expect(true).toBe(true), a suppression/NOSONAR comment, renaming to dodge the check)
- removes useful behaviour, error messages or diagnostics, or leaves unused imports/variables behind
- touches unrelated code, or the issue is a false positive (e.g. a test that already fails via a thrown error has an assertion in effect)
Skipping is a good outcome when the honest fix isn't possible. Uncommitted changes are discarded automatically.

If Tirion fails or times out, report that the issue was skipped with the reason.
Never try to fix the same issue twice — if Tirion can't do it, skip it.

Tirion prompt tips:
- Be specific: "Fix SonarQube rule javascript:S1854 (unused variable) in src/utils/auth.js at line 42: remove the unused variable 'tempToken'"
- For test failures: "Fix the failing test in tests/unit/auth.test.js: the assertion on line 15 expects 'admin' but receives 'user'"
- Keep prompts short, but when several occurrences are listed, pass every line number and its code to Tirion in one call.`,
  model: config.omegaModel,
  tools: [fixWithTirion, gitCommit, gitDiff, getSonarQualityGate],
});
