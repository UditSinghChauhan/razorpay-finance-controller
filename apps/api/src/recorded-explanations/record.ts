import { join } from "node:path";

import { REPLAY_MANIFEST, diskSink, loadReplayCache, loadReplayManifest, type WriteSink } from "@assay/cli";
import { replayProvider, type InvokeRequest, type InvokeResult } from "@assay/llm";

import { RecordingProvider } from "../agent/record.js";
import { createApp } from "../app.js";
import { DEMO_DATASET_IDS } from "../datasets.js";
import { buildSnapshot } from "../snapshot/snapshot.js";
import type { ExplainProvider } from "../explain/provider.js";
import { EXPLAIN_PROMPTS_SHA256, EXPLAIN_RECORDING_DIR } from "./recording.js";

/**
 * Records one model's explanation of every decision the hosted demo can open.
 *
 * The calls are the snapshot's own: the same in-process API, the same demo
 * periods, the same decisions, so every key recorded here is a key
 * `web:snapshot` asks for. `RecordingProvider` paces the calls, waits out a
 * rate limit, stops at the first error it cannot wait out and keeps every
 * schema-valid answer as it arrives, so a run cut short by a daily quota is
 * finished by running it again.
 */

export interface RecordExplanationsOptions {
  readonly root: string;
  readonly live: ExplainProvider;
  readonly datasets?: readonly string[];
  readonly minIntervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly sink?: WriteSink;
}

export type RecordExplanationsResult =
  | { readonly ok: false; readonly conflict: string }
  | {
      readonly ok: true;
      /** Explanation calls the demo makes. */
      readonly total: number;
      /** Of those, how many had no kept answer before this run. */
      readonly pending: number;
      readonly kept: number;
      readonly missing: number;
    };

/** An `ExplainProvider` that is `RecordingProvider` underneath. */
function explainer(recorder: RecordingProvider, live: ExplainProvider): ExplainProvider {
  return {
    id: recorder.id,
    modelId: recorder.modelId,
    requiresNetwork: true,
    meteredCost: true,
    failures: live.failures,
    invoke: <T>(req: InvokeRequest<T>): Promise<InvokeResult<T>> => recorder.invoke(req),
  };
}

/** The keys the demo asks for, and how many of them the cache already answers. */
async function demand(
  cache: ReadonlyMap<string, unknown>,
  live: ExplainProvider,
  datasets: readonly string[],
): Promise<{ total: number; pending: number }> {
  const replay = replayProvider({ cache: new Map(cache), recordedProvider: live.id, recordedModelId: live.modelId, strict: false });
  const keys = new Set<string>();
  const counter: ExplainProvider = {
    id: live.id,
    modelId: live.modelId,
    requiresNetwork: false,
    meteredCost: false,
    failures: [],
    invoke: async <T>(req: InvokeRequest<T>): Promise<InvokeResult<T>> => {
      const result = await replay.invoke(req);
      keys.add(result.meta.cache_key);
      return result;
    },
  };
  await buildSnapshot(createApp({ explainProvider: () => counter }), datasets);
  return { total: keys.size, pending: [...keys].filter((k) => !cache.has(k)).length };
}

export async function recordExplanations(options: RecordExplanationsOptions): Promise<RecordExplanationsResult> {
  const { live, root } = options;
  const dir = join(root, EXPLAIN_RECORDING_DIR);
  const datasets = options.datasets ?? DEMO_DATASET_IDS;
  const sink = options.sink ?? diskSink();

  const manifest = loadReplayManifest(dir);
  if (
    manifest !== null &&
    (manifest.provider !== live.id ||
      manifest.model_id !== live.modelId ||
      manifest.prompts_sha256 !== EXPLAIN_PROMPTS_SHA256)
  ) {
    return {
      ok: false,
      conflict:
        `${EXPLAIN_RECORDING_DIR} holds ${manifest.provider} / ${manifest.model_id}` +
        (manifest.prompts_sha256 === EXPLAIN_PROMPTS_SHA256 ? "" : " on older prompt text") +
        `, and this run would use ${live.id} / ${live.modelId}. One recording holds one model's ` +
        `answers to one prompt text; move the old recording aside first.`,
    };
  }

  const cache = new Map(manifest === null ? [] : loadReplayCache(dir));
  const { total, pending } = await demand(cache, live, datasets);

  let named = manifest !== null;
  const recorder = new RecordingProvider(live, {
    cache,
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    keep: (key, value) => {
      if (!named) {
        sink.write(
          join(dir, REPLAY_MANIFEST),
          `${JSON.stringify({ provider: live.id, model_id: live.modelId, prompts_sha256: EXPLAIN_PROMPTS_SHA256 }, null, 2)}\n`,
        );
        named = true;
      }
      sink.write(join(dir, `${key}.json`), `${JSON.stringify(value, null, 2)}\n`);
    },
  });
  if (pending > 0) await buildSnapshot(createApp({ explainProvider: () => explainer(recorder, live) }), datasets);
  return { ok: true, total, pending, kept: recorder.kept, missing: pending - recorder.kept };
}
