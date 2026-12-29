import { createHash } from "node:crypto";
import { join } from "node:path";

import { loadReplayCache, loadReplayManifest } from "@assay/cli";
import {
  replayProvider,
  type InvokeRequest,
  type InvokeResult,
  type LlmProvider,
  type StructuredRoleInput,
} from "@assay/llm";

import { EXPLAIN_PROMPTS } from "../explain/config.js";
import type { ExplainFailure } from "../explain/failure.js";
import type { ExplainProvider } from "../explain/provider.js";

/**
 * Explanations recorded once from a real model, so the hosted demo can show
 * them with no key and no live call.
 *
 * `pnpm run explain:record` fills this directory; `pnpm run web:snapshot`
 * replays it. One directory holds one model's answers to one prompt text, as
 * `fixtures/agent-recording/` does for the run loop. A replayed answer goes
 * through the same schema, identifier and figure checks a live one does, so a
 * recorded answer that was rejected is shown rejected.
 */
export const EXPLAIN_RECORDING_DIR = "fixtures/explain-recording";

/**
 * The prompt text a recording was made with. The cache key names the prompt
 * id, not its text, so this is what shows that the text moved under the id.
 * The user turn is hashed by what it renders for a fixed input, for the reason
 * `agent/prompts.ts` gives.
 */
export const EXPLAIN_PROMPTS_SHA256: string = createHash("sha256")
  .update(
    JSON.stringify(
      [...EXPLAIN_PROMPTS].map(([id, t]) => [id, t.system, t.user({} as StructuredRoleInput)]),
    ),
  )
  .digest("hex");

/** What the panel says for a decision the recording holds no answer for. */
export const NOT_RECORDED: ExplainFailure = Object.freeze({
  code: "PROVIDER_UNAVAILABLE",
  message:
    "No AI answer was recorded for this decision, so there is none to show. " +
    "ASSAY's own summary of the same evidence is below.",
});

/** The recorded answers, as the explain route's provider. */
class RecordedExplanations implements ExplainProvider {
  readonly id: LlmProvider["id"];
  readonly modelId: string;
  readonly requiresNetwork = false;
  readonly meteredCost = false;
  readonly answersFor: LlmProvider["id"];
  readonly failures: ExplainFailure[] = [];
  readonly #replay: LlmProvider;

  constructor(replay: LlmProvider) {
    this.#replay = replay;
    this.id = replay.id;
    this.modelId = replay.modelId;
    this.answersFor = replay.answersFor ?? replay.id;
  }

  async invoke<T>(req: InvokeRequest<T>): Promise<InvokeResult<T>> {
    const result = await this.#replay.invoke(req);
    if (result.meta.failure === "CACHE_MISS") this.failures.push(NOT_RECORDED);
    return result;
  }
}

export type RecordedExplainer =
  | { readonly status: "absent" }
  | { readonly status: "stale"; readonly modelId: string }
  | {
      readonly status: "ready";
      readonly modelId: string;
      readonly answers: number;
      /** A fresh provider per request, so one request's misses never reach another's panel. */
      readonly provider: () => ExplainProvider;
    };

/** The recording under `root`, ready to serve, or why it cannot be. */
export function recordedExplainer(root: string): RecordedExplainer {
  const dir = join(root, EXPLAIN_RECORDING_DIR);
  const manifest = loadReplayManifest(dir);
  if (manifest === null) return { status: "absent" };
  if (manifest.prompts_sha256 !== EXPLAIN_PROMPTS_SHA256) {
    return { status: "stale", modelId: manifest.model_id };
  }
  const cache = loadReplayCache(dir);
  return {
    status: "ready",
    modelId: manifest.model_id,
    answers: cache.size,
    provider: () =>
      new RecordedExplanations(
        replayProvider({
          cache,
          recordedProvider: manifest.provider,
          recordedModelId: manifest.model_id,
          strict: false,
        }),
      ),
  };
}
