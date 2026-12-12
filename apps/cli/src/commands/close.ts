import { CLOSE_GATE_IDS } from "@assay/ledger";

import { executeDataset, rupees } from "./run.js";
import type { Command, CommandContext } from "./types.js";

/**
 * `assay close` — attempt the period close over one dataset and say why it
 * came out the way it did.
 *
 * `RECONCILIATION_SPEC.md §10.1` defines five gates and `§10.2` three outcomes;
 * `DECISION_BRIEF.md §L.1` rule 7 fixes the consequence: *"The period ends
 * `CLOSED`, `OPEN` or `BLOCKED`. A close report is emitted for the first two and
 * **never** for `BLOCKED`."*
 *
 * **Nothing is computed here.** The gates and the outcome are `packages/ledger`
 * Layer B's (`close-gate.ts`, `close.ts`), and the composed run already calls
 * them. This command runs the dataset exactly as `assay run` does and prints
 * the ledger's verdict: each gate with its findings, the unresolved value
 * against the threshold, and the outcome those two decide. A second reading of
 * `§10.1`'s item partition in this package is the drift spec 1.4.0 settled.
 *
 * **Exit code.** `0` for any outcome. `OPEN` or `BLOCKED` is a finding about the
 * period, which a controller acts on; it is not a failure of the command.
 */
/** Short labels for `CLOSE_GATE_IDS`, in its §10.1 order. */
const GATE_LABELS = Object.freeze([
  "G1 all terminal",
  "G2 trial balance",
  "G3 Suspense",
  "G4 hash chain",
  "G5 invariants",
]);

async function run(context: CommandContext): Promise<void> {
  const { result } = await executeDataset(context);
  const { chain, close } = result.evidence;
  const failed = new Set<string>(close.gate.failed_gates);

  context.out(`run_id              ${chain.run_id}`);
  CLOSE_GATE_IDS.forEach((gate, index) => {
    const label = GATE_LABELS[index] ?? gate;
    context.out(`${label.padEnd(20)}${failed.has(gate) ? "FAIL" : "PASS"}`);
    for (const finding of close.gate.findings.filter((f) => f.gate === gate)) {
      context.out(`  ${finding.code}${finding.subject === null ? "" : ` ${finding.subject}`}: ${finding.detail}`);
    }
  });

  const unresolved = close.gate.unresolved_value_paise;
  const threshold = close.close_threshold_paise;
  context.out(`batch_value         ${rupees(close.report?.batch_value_paise ?? null)}`);
  context.out(`unresolved_value    ${rupees(unresolved)}`);
  context.out(`  abstained         ${rupees(close.gate.value_abstained_paise)}`);
  context.out(`  exceptions        ${rupees(close.gate.value_exceptions_paise)}`);
  context.out(`close_threshold     ${rupees(threshold)}`);
  context.out(`period_status       ${close.period_status}`);

  // The reason, in the words of §10.2's table, from the values printed above.
  if (close.period_status === "BLOCKED") {
    context.out(`because             a gate failed; no close report is emitted (§L.1 rule 7)`);
  } else if (close.period_status === "OPEN") {
    context.out(`because             unresolved value is above the threshold; resolve the queue to close`);
  } else {
    context.out(`because             every gate passed and unresolved value is within the threshold`);
  }
}

export const closeCommand: Command = {
  name: "close",
  summary: "Attempt gates G1-G5 over a dataset and explain the outcome (CLOSED / OPEN / BLOCKED).",
  flags: {
    dataset: {
      kind: "string",
      describe: "A dataset directory holding observations.jsonl, or the file itself.",
    },
  },
  run,
};
