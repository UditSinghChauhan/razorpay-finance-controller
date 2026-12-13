import { fileURLToPath } from "node:url";
import { join } from "node:path";

import {
  AGENT_RECORDING_DIR,
  REPLAY_MANIFEST,
  diskSink,
  MESSY_RECOVERY_MIN,
  gateFailures,
  loadReplayCache,
  loadReplayManifest,
  recordedDatasets,
  reportDataset,
  type DatasetReport,
} from "@assay/cli";
import { ReplayCacheMissError, replayProvider, type LlmProvider } from "@assay/llm";

import { resolveProvider } from "../explain/config.js";
import { AGENT_PROMPTS, AGENT_PROMPTS_SHA256 } from "./prompts.js";
import { DEFAULT_MIN_INTERVAL_MS, RecordingProvider } from "./record.js";

/**
 * `pnpm run agent:record` and `pnpm run agent:report`.
 *
 * `record` runs every dataset `recordedDatasets` lists against the model configured in
 * `.env` and keeps each answer in `fixtures/agent-recording/`; run it again and it
 * asks only for what is still missing. `report` needs no key: it replays that
 * cache strictly and prints the same table. Neither prints a credential, a
 * prompt or a model answer; only counts and the model id.
 * `ASSAY_RECORD_INTERVAL_MS` sets the gap between live calls (default 4000).
 */

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CACHE_DIR = join(ROOT, AGENT_RECORDING_DIR);

const out = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function row(r: DatasetReport, failures: readonly string[]): string {
  const calls = (t: DatasetReport["r1"]): string =>
    t.calls === 0 ? "-" : `${String(t.accepted)}/${String(t.calls)}`;
  const links =
    r.nullRef === 0
      ? "-"
      : `${String(r.linked)}/${String(r.nullRef)} (offline ${String(r.offlineLinked)})` +
        (r.wrong === null ? "" : `, wrong ${String(r.wrong)}`);
  return [
    r.name.padEnd(26),
    `R1 ${calls(r.r1)}`.padEnd(10),
    `R3 ${calls(r.r3)}`.padEnd(8),
    `linked ${links}`.padEnd(38),
    `changed vs offline ${String(r.changedVsOffline)}`.padEnd(22),
    failures.length === 0 ? "pass" : `FAIL: ${failures.join("; ")}`,
  ].join(" ");
}

/** Prints one row per dataset and returns how many fail Gate B. */
async function report(provider: LlmProvider): Promise<number> {
  out("R1, R3: calls the model answered / calls made. linked: bank lines with no reference put with a settlement.");
  out(`Gate B: no wrong link, none the offline reader links lost, and on +messy at least ${String(MESSY_RECOVERY_MIN.numerator)}/${String(MESSY_RECOVERY_MIN.denominator)} of the lines it misses recovered.`);
  let failed = 0;
  for (const dataset of recordedDatasets(ROOT)) {
    const r = await reportDataset(dataset, provider);
    const failures = gateFailures(dataset, r);
    if (failures.length > 0) failed += 1;
    out(row(r, failures));
  }
  out(failed === 0 ? "Gate B: pass" : `Gate B: FAIL on ${String(failed)} datasets`);
  return failed;
}

async function record(): Promise<number> {
  const resolved = resolveProvider(process.env, AGENT_PROMPTS);
  if (!resolved.ok) {
    out(`model: unavailable (${resolved.failure.code}). ${resolved.failure.message}`);
    return 2;
  }
  const live = resolved.provider;
  const manifest = loadReplayManifest(CACHE_DIR);
  if (
    manifest !== null &&
    (manifest.provider !== live.id ||
      manifest.model_id !== live.modelId ||
      manifest.prompts_sha256 !== AGENT_PROMPTS_SHA256)
  ) {
    out(
      `${AGENT_RECORDING_DIR} holds ${manifest.provider} / ${manifest.model_id}` +
        (manifest.prompts_sha256 === AGENT_PROMPTS_SHA256 ? "" : " on older prompt text") +
        `, and this run would use ${live.id} / ${live.modelId}. One recording holds one model's ` +
        `answers to one set of prompts; move the old recording aside first.`,
    );
    return 2;
  }

  const sink = diskSink();
  const cache = new Map(manifest === null ? [] : loadReplayCache(CACHE_DIR));
  // Written with the first kept answer, so a run that keeps none leaves no
  // manifest naming an empty cache.
  let named = manifest !== null;
  const interval = Number(process.env["ASSAY_RECORD_INTERVAL_MS"] ?? DEFAULT_MIN_INTERVAL_MS);
  const minIntervalMs = Number.isSafeInteger(interval) && interval >= 0 ? interval : DEFAULT_MIN_INTERVAL_MS;
  const recorder = new RecordingProvider(live, {
    cache,
    minIntervalMs,
    keep: (key, value) => {
      if (!named) {
        sink.write(
          join(CACHE_DIR, REPLAY_MANIFEST),
          `${JSON.stringify({ provider: live.id, model_id: live.modelId, prompts_sha256: AGENT_PROMPTS_SHA256 }, null, 2)}\n`,
        );
        named = true;
      }
      sink.write(join(CACHE_DIR, `${key}.json`), `${JSON.stringify(value, null, 2)}\n`);
    },
  });

  out(
    `model: ${live.id} / ${live.modelId}; ${String(cache.size)} answers already kept; ` +
      `at most one call every ${String(minIntervalMs / 1000)} s`,
  );
  await report(recorder);

  const missing = recorder.missing();
  out(`kept ${String(recorder.kept)} new answers; ${String(cache.size)} in ${AGENT_RECORDING_DIR}`);
  if (missing.length === 0) {
    out("complete: every call has a kept answer. `pnpm run agent:report` replays it with no key.");
    return 0;
  }
  const codes = new Map<string, number>();
  for (const f of live.failures) codes.set(f.code, (codes.get(f.code) ?? 0) + 1);
  out(
    `incomplete: ${String(missing.length)} calls have no kept answer (` +
      [...codes].map(([code, n]) => `${code} x${String(n)}`).join(", ") +
      "). Run the same command again; it asks only for those.",
  );
  return 1;
}

async function main(): Promise<number> {
  const mode = process.argv[3];
  if (mode === "record") return record();
  if (mode === "report") {
    const manifest = loadReplayManifest(CACHE_DIR);
    if (manifest === null) {
      out(`no ${REPLAY_MANIFEST} in ${AGENT_RECORDING_DIR}; run pnpm run agent:record first.`);
      return 2;
    }
    if (manifest.prompts_sha256 !== AGENT_PROMPTS_SHA256) {
      out(`${AGENT_RECORDING_DIR} was recorded on older prompt text; run pnpm run agent:record.`);
      return 1;
    }
    out(`replaying ${manifest.provider} / ${manifest.model_id} from ${AGENT_RECORDING_DIR}, no key used`);
    try {
      const failed = await report(
        replayProvider({
          cache: loadReplayCache(CACHE_DIR),
          recordedProvider: manifest.provider,
          recordedModelId: manifest.model_id,
          strict: true,
        }),
      );
      return failed === 0 ? 0 : 1;
    } catch (error) {
      if (!(error instanceof ReplayCacheMissError)) throw error;
      out(`${AGENT_RECORDING_DIR} is missing an answer this run needs; run pnpm run agent:record.`);
      return 1;
    }
  }
  out("usage: assay-api agent record|report");
  return 2;
}

process.exitCode = await main();
