import {
  replayProvider,
  type InvokeRequest,
  type InvokeResult,
  type LlmProvider,
} from "@assay/llm";

/**
 * A live provider behind the committed cache: answer from the cache when it
 * holds the key, otherwise ask the live model, pace the call, and keep every
 * schema-valid answer.
 *
 * A recording run therefore makes exactly the decisions a replay of its cache
 * makes. A retry on the same input is served from the cache, as replay would
 * serve it, so a rejected answer is rejected the same way twice. An answer
 * that is kept is kept whole, whether or not grounding later rejects it,
 * because replay has to reproduce the rejection too.
 *
 * A call that returns no valid value is not kept: the run falls back to
 * offline for it, and the recorder reports it as missing. A call that still
 * throws after the rate-limit waits (a bad key, no network, a spent daily
 * quota) stops live calls for the rest of the run, so an outage costs one
 * error rather than one per question. Running again asks only for what is
 * missing.
 */

/** Minimum gap between live calls: about 15 a minute, under free-tier limits. */
export const DEFAULT_MIN_INTERVAL_MS = 4_000;

/** Waits after a 429 before asking again; then the call is reported missing. */
const RATE_LIMIT_BACKOFF_MS = Object.freeze([20_000, 60_000]);

export interface RecordingOptions {
  readonly cache: Map<string, unknown>;
  /** Persists one new entry. */
  readonly keep: (cacheKey: string, value: unknown) => void;
  readonly minIntervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

function status(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
}

export class RecordingProvider implements LlmProvider {
  readonly id: LlmProvider["id"];
  readonly modelId: string;
  readonly requiresNetwork = true;
  readonly meteredCost = true;
  /** Every key this run asked for, cached or not. */
  readonly used = new Set<string>();
  /** Keys answered live and kept this run. */
  kept = 0;

  readonly #live: LlmProvider;
  readonly #cached: LlmProvider;
  readonly #options: RecordingOptions;
  readonly #sleep: (ms: number) => Promise<void>;
  #nextAt = 0;
  #halted: unknown = undefined;

  constructor(live: LlmProvider, options: RecordingOptions) {
    this.#live = live;
    this.id = live.id;
    this.modelId = live.modelId;
    this.#options = options;
    this.#sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    this.#cached = replayProvider({
      cache: options.cache,
      recordedProvider: live.id,
      recordedModelId: live.modelId,
      strict: false,
    });
  }

  /** Keys asked for that have no kept answer: what a strict replay would miss. */
  missing(): readonly string[] {
    return [...this.used].filter((key) => !this.#options.cache.has(key));
  }

  async invoke<T>(req: InvokeRequest<T>): Promise<InvokeResult<T>> {
    const cached = await this.#cached.invoke(req);
    const key = cached.meta.cache_key;
    this.used.add(key);
    if (cached.meta.cache_hit) return cached;
    if (this.#halted !== undefined) throw this.#halted;

    let result: InvokeResult<T>;
    try {
      result = await this.#paced(() => this.#live.invoke(req));
    } catch (error) {
      this.#halted = error;
      throw error;
    }
    if (result.value !== null) {
      this.#options.cache.set(key, result.value);
      this.#options.keep(key, result.value);
      this.kept += 1;
    }
    return result;
  }

  async #paced<R>(call: () => Promise<R>): Promise<R> {
    for (let attempt = 0; ; attempt += 1) {
      const wait = this.#nextAt - Date.now();
      if (wait > 0) await this.#sleep(wait);
      this.#nextAt = Date.now() + (this.#options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
      try {
        return await call();
      } catch (error) {
        const backoff = RATE_LIMIT_BACKOFF_MS[attempt];
        if (status(error) !== 429 || backoff === undefined) throw error;
        await this.#sleep(backoff);
      }
    }
  }
}
