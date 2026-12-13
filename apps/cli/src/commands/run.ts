import type { Observation } from "@assay/domain";
import { verifyChain } from "@assay/ledger";

import { requireFlag, stringFlag } from "../args.js";
import { runAssayComposedFull, runIdentityFor, type AssayRunResult } from "../agents/assay.js";
import { loadNarrations } from "../artifacts/narrations.js";
import { loadObservations } from "../artifacts/observations.js";
import { encodeJsonl } from "../artifacts/jsonl.js";
import { CliError, EXIT, UsageError } from "../errors.js";
import { isDirectory, join } from "../fs/io.js";
import type { Command, CommandContext } from "./types.js";

/**
 * `assay run` — drive one dataset through the whole pipeline, verify the chain
 * it produced, and optionally persist the run for `assay verify` to re-check.
 *
 * **What runs.** The same composition the product API and the scored sweep
 * drive: S1 anchoring, the S1 -> S2 seam, S2 candidates, S3 decomposition, S4
 * solving with the §6.2 probe loop, S5 validation, the ledger's single write
 * path, and §10.4's close attempt. Nothing here re-implements a stage; this
 * command reads a file, calls {@link runAssayComposedFull}, re-verifies the hash
 * chain the run returned, and prints what it found.
 *
 * **Same run, same root.** With the default `--llm=offline` the run's config is
 * {@link PRODUCT_RUN_CONFIG}, which `apps/api` also runs under, and the run id
 * and ledger root are content-addressed from the observations and that config.
 * So `assay run --dataset demo/demo-500` and `POST /runs {"dataset":"demo-500"}`
 * report the same `run_id` and the same `ledger_root_hash`.
 *
 * **Persistence is opt-in.** `--out <dir>` writes the three files
 * `assay verify` reads: `manifest.json` (the genesis inputs), the Layer A event
 * log as `ledger_events.jsonl`, and `ledger_root_hash.txt`. Nothing is written
 * without it, because `runs/` holds committed scored artifacts and a demo run
 * should not appear there by accident.
 *
 * **Exit codes.** `0` when the run completes and its chain re-verifies (genesis,
 * every link, the root hash and the trial balance). `1` when re-verification
 * fails. A period that does not close is a finding about the data, not a
 * failure of the command, so it exits `0` and says which gates held.
 */

/**
 * The config every product-surface run executes under: offline, unscored.
 *
 * `split: "train"` because `RunConfig` requires one of three splits and a demo
 * fixture belongs to none; `train` is the split `EVALUATION_SPEC.md §2` never
 * scores, so it cannot be mistaken for a scored unit. `apps/api` imports this
 * constant rather than spelling its own, so the CLI and the API cannot drift
 * into minting different run ids for the same dataset.
 */
export const PRODUCT_RUN_CONFIG = Object.freeze({
  llm_mode: "offline",
  strict_replay: false,
  split: "train",
  seed: 0,
} as const);

/** The same, serving the committed model recording keylessly ({@link recordingReplay}). */
export const PRODUCT_REPLAY_CONFIG = Object.freeze({ ...PRODUCT_RUN_CONFIG, llm_mode: "replay" } as const);

const OBSERVATIONS_FILE = "observations.jsonl";
export const RUN_MANIFEST_FILE = "manifest.json";
export const LEDGER_EVENTS_FILE = "ledger_events.jsonl";
export const ROOT_HASH_FILE = "ledger_root_hash.txt";

/** Raised when the chain a run returned does not re-verify. */
export class RunVerificationFailed extends CliError {
  constructor(message: string) {
    super(message, EXIT.FAILURE);
    this.name = "RunVerificationFailed";
  }
}

/** `--dataset` names a dataset directory or its `observations.jsonl` directly. */
function observationsPath(dataset: string): string {
  return isDirectory(dataset) ? join(dataset, OBSERVATIONS_FILE) : dataset;
}

/** Format paise as rupees with Indian digit grouping, e.g. `₹13,49,438.59`. */
export function rupees(paise: number | null): string {
  if (paise === null) return "n/a";
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const whole = Math.trunc(abs / 100).toLocaleString("en-IN");
  return `${sign}₹${whole}.${String(abs % 100).padStart(2, "0")}`;
}

const pass = (ok: boolean): string => (ok ? "PASS" : "FAIL");

/** One executed dataset, as `assay run` and `assay close` both need it. */
export interface ExecutedDataset {
  readonly dataset: string;
  readonly observations: readonly Observation[];
  readonly config: RunConfigLike;
  readonly result: AssayRunResult;
}

type RunConfigLike = Parameters<typeof runIdentityFor>[1];

/**
 * Read `--dataset` and run it through the composed pipeline under the product
 * config. Shared so `run` and `close` execute one run, not two that could
 * differ in config.
 */
export async function executeDataset(context: CommandContext): Promise<ExecutedDataset> {
  const dataset = requireFlag(context.args, "dataset");
  const mode = context.config.llmProvider;
  if (mode !== "offline" && mode !== "replay") {
    throw new UsageError(
      `assay run executes in --llm=offline or --llm=replay; got --llm=${mode}. ` +
        `A live provider is never called from a run.`,
    );
  }
  // `strict_replay` governs a replay cache miss and nothing else, so an offline
  // run carries the product config's `false` whatever the flag says. It enters
  // the config hash, and an offline run that varied on it would mint a second
  // run id for the same execution.
  const config = {
    ...PRODUCT_RUN_CONFIG,
    llm_mode: mode,
    strict_replay: mode === "replay" ? context.config.strictReplay : PRODUCT_RUN_CONFIG.strict_replay,
  };

  const path = observationsPath(dataset);
  const observations = loadObservations(path);
  const narrations = loadNarrations(path);
  const result = await runAssayComposedFull(
    { observations, config },
    { agentId: "ASSAY", ...(narrations === null ? {} : { narrations }) },
  );
  return { dataset, observations, config, result };
}

async function run(context: CommandContext): Promise<void> {
  const outDir = stringFlag(context.args, "out");
  const { dataset, observations, config, result } = await executeDataset(context);
  const { run: agentRun, evidence } = result;
  const { chain, close, projection } = evidence;

  // Re-verify what the run returned, from genesis, as `assay verify` and
  // `GET /runs/:id/ledger/verify` do. A run is not reported as complete on the
  // strength of the code path that produced it.
  const verification = verifyChain(chain.genesis_hash, chain.events, chain.root_hash);
  const rootMatches = !verification.failures.some((f) => f.check === "ROOT_HASH");
  const linksOk = !verification.failures.some(
    (f) => f.check !== "ROOT_HASH" && f.check !== "TRIAL_BALANCE",
  );
  const trialBalanceOk = !verification.failures.some((f) => f.check === "TRIAL_BALANCE");

  const states: Record<string, number> = {};
  for (const outcome of agentRun.outcomes) states[outcome.state] = (states[outcome.state] ?? 0) + 1;

  context.out(`run_id              ${chain.run_id}`);
  context.out(`dataset             ${dataset}`);
  context.out(`llm_mode            ${config.llm_mode}`);
  context.out(`observations        ${String(observations.length)}`);
  for (const [state, count] of Object.entries(states).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    context.out(`  ${state.padEnd(18)}${String(count)}`);
  }
  context.out(`decisions           ${String(evidence.decisions.length)}`);
  context.out(`abstentions         ${String(agentRun.abstentions.length)}`);
  context.out(`open_exceptions     ${String(agentRun.open_exceptions.length)}`);
  context.out(`certificates        ${String(evidence.certificates.length)}`);
  context.out(`probes_spent        ${String(agentRun.probes_spent)}`);
  context.out(`batch_value         ${rupees(close.report?.batch_value_paise ?? null)}`);
  context.out(`unresolved_value    ${rupees(close.gate.unresolved_value_paise)}`);
  context.out(`period_status       ${close.period_status}`);
  context.out(`event_count         ${String(chain.events.length)}`);
  context.out(`ledger_root_hash    ${chain.root_hash}`);
  // The close gates are packages/ledger's; this prints the verdict it returned
  // and recomputes none of them. G4 and G2 are re-checked above from genesis.
  const failed = close.gate.failed_gates;
  context.out(`close_gates         ${failed.length === 0 ? "G1-G5 PASS" : `FAILED ${failed.join(", ")}`}`);
  context.out(`G4 hash chain       ${pass(linksOk && rootMatches)}`);
  context.out(`G2 trial balance    ${pass(trialBalanceOk && projection.trialBalanceOk)}`);

  if (!linksOk || !rootMatches || !trialBalanceOk) {
    for (const failure of verification.failures) {
      context.out(`  ${failure.check} at seq ${String(failure.seq)}: ${failure.detail}`);
    }
    throw new RunVerificationFailed(
      "assay run: the chain this run produced does not re-verify from genesis; nothing was written.",
    );
  }

  if (outDir !== null) {
    const identity = runIdentityFor(observations, config);
    const manifest = {
      run_id: identity.run_id,
      dataset_hash: identity.dataset_hash,
      engine_commit: identity.engine_commit,
      config_hash: identity.config_hash,
      llm_provider: config.llm_mode,
      llm_cache_hash: null,
      genesis_hash: chain.genesis_hash,
    };
    context.sink.write(join(outDir, RUN_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    context.sink.write(join(outDir, LEDGER_EVENTS_FILE), encodeJsonl(chain.events));
    context.sink.write(join(outDir, ROOT_HASH_FILE), `${chain.root_hash}\n`);
    context.out(`written             ${outDir}`);
    context.out(`check it with       assay verify --run ${outDir}`);
  }
}

export const runCommand: Command = {
  name: "run",
  summary: "Run one dataset through S1-S5, the probe loop, the ledger and the close gates.",
  flags: {
    dataset: {
      kind: "string",
      describe: "A dataset directory holding observations.jsonl, or the file itself.",
    },
    out: {
      kind: "string",
      describe: "Write manifest.json, ledger_events.jsonl and ledger_root_hash.txt here.",
    },
  },
  run,
};
