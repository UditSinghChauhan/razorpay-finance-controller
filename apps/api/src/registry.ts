import {
  PRODUCT_REPLAY_CONFIG,
  PRODUCT_RUN_CONFIG,
  loadNarrations,
  loadObservations,
  recordingReplay,
  runAssayComposedFull,
  type AssayRunResult,
  type DecisionEvidence,
} from "@assay/cli";
import type { LlmProvider } from "@assay/llm";
import type { Observation } from "@assay/domain";
import type { LedgerEvent } from "@assay/ledger";

import { REPO_ROOT, observationsPathFor, type DemoDatasetId } from "./datasets.js";

/**
 * The in-process run store — a `Map`, deliberately.
 *
 * `ARCHITECTURE.md §8` names the eventual store *"SQLite, single file, WAL
 * mode, via `better-sqlite3`"*, which is in no manifest in this workspace and is
 * not built here. This is the presentation prototype's registry and says so:
 * it holds runs for the life of the process and persists nothing.
 *
 * **Nothing is recomputed on read.** The run is executed once, on `POST /runs`,
 * and every later request reads the {@link AssayRunResult} that execution
 * returned. A registry that re-ran the pipeline per request would make two
 * requests two runs, and `GET /runs/:id/decisions/:decision_id` would be
 * answering about a different chain from the one `GET /runs/:id/close` reported.
 */

/** One executed run, with the two indexes the read endpoints need. */
export interface StoredRun {
  /**
   * `DATA_MODEL.md §16`'s run identifier, minted by the engine from
   * `(dataset_hash, config_hash)`.
   *
   * **Content-addressed, so it is stable across executions.** Two `POST /runs`
   * over the same dataset in the same mode produce the same id and the same
   * chain — which is `I9`/metric 23's determinism, visible in the API rather
   * than asserted about it. The registry therefore replaces an entry with an
   * identical one rather than accumulating duplicates.
   */
  readonly run_id: string;
  readonly dataset: DemoDatasetId;
  readonly agent_id: string;
  readonly llm_provider: RunMode;
  readonly observation_count: number;
  /** Exactly what `runAssayComposedFull` returned. Never edited, never rebuilt. */
  readonly result: AssayRunResult;
  readonly decisionsById: ReadonlyMap<string, DecisionEvidence>;
  readonly eventsById: ReadonlyMap<string, LedgerEvent>;
  /**
   * The observation set this run was executed over, by `obs_id`.
   *
   * Held for the same reason the two indexes above are: the run already read
   * these and a second read would be a second thing to keep in step. Its one
   * consumer is `allocation.ts`, which prices a certificate's members from the
   * observations they name — a lookup, not a re-run.
   */
  readonly observationsById: ReadonlyMap<string, Observation>;
  /** The untrusted narrations the run was given, by bank line `obs_id`; empty when none. */
  readonly narrations: ReadonlyMap<string, string>;
}

/**
 * `PROJECT_SPEC.md §10`'s demo path: *"runnable with `--llm=offline` so it
 * cannot fail on a network"*.
 *
 * `EVALUATION_SPEC.md §2` reserves `replay` for **scored** runs and this API
 * scores nothing, so `offline` is not merely the default here — it is the only
 * mode the type admits.
 */
const OFFLINE = PRODUCT_RUN_CONFIG;

// The config is `@assay/cli`'s, not spelled here, so `assay run --dataset
// demo/<id>` and `POST /runs` execute under one value and report the same
// run id and ledger root. It is a structural literal rather than an annotated
// `RunConfig`, so this package still declares no dependency on the scorer.

/**
 * `offline` consults no model. `replay` serves the committed model recording
 * with no network and no key (`recordingReplay`), so the demo can show the
 * agent loop and still cannot fail on a network.
 */
export const RUN_MODES = Object.freeze(["offline", "replay"] as const);
export type RunMode = (typeof RUN_MODES)[number];

/** Thrown by {@link RunRegistry.create} when `replay` is asked and no recording is committed. */
export class RecordingUnavailableError extends Error {}

/** How a run is executed. Injectable so a test can supply a fixture root or a stand-in model. */
export interface RegistryOptions {
  readonly datasetRoot?: string | undefined;
  /** The provider `replay` runs use; defaults to the committed recording, `null` for none. */
  readonly replay?: LlmProvider | null;
}

export class RunRegistry {
  readonly #runs = new Map<string, StoredRun>();
  readonly #datasetRoot: string | undefined;
  #replay: LlmProvider | null | undefined;

  constructor(options: RegistryOptions = {}) {
    this.#datasetRoot = options.datasetRoot;
    this.#replay = options.replay;
  }

  /**
   * Execute one allowlisted dataset through the existing ASSAY composition.
   *
   * This function is the whole adapter: it resolves a name to a path, hands the
   * path to `@assay/cli`'s guarded reader, and hands the observations to
   * `@assay/cli`'s composed run. It evaluates no constraint, ranks no candidate,
   * mints no decision and reads no threshold — `apps/api` holds no
   * reconciliation logic of any kind, which is what `ARCHITECTURE.md §3`'s
   * *"thin HTTP over engine + ledger"* means.
   */
  async create(dataset: DemoDatasetId, mode: RunMode = "offline"): Promise<StoredRun> {
    const provider = mode === "replay" ? this.#replayProvider() : undefined;
    const path = observationsPathFor(dataset, this.#datasetRoot);
    const observations = loadObservations(path);
    const narrations = loadNarrations(path);
    const result = await runAssayComposedFull(
      { observations, config: mode === "replay" ? PRODUCT_REPLAY_CONFIG : OFFLINE },
      {
        agentId: "ASSAY",
        ...(narrations === null ? {} : { narrations }),
        ...(provider === undefined ? {} : { provider }),
      },
    );

    const stored: StoredRun = {
      run_id: result.evidence.chain.run_id,
      dataset,
      agent_id: result.run.agent_id,
      llm_provider: mode,
      observation_count: observations.length,
      result,
      decisionsById: new Map(result.evidence.decisions.map((d) => [d.decision_id as string, d])),
      eventsById: new Map(result.evidence.chain.events.map((e) => [e.evt_id as string, e])),
      observationsById: new Map(observations.map((o) => [o.obs_id as string, o])),
      narrations: narrations ?? new Map(),
    };
    this.#runs.set(stored.run_id, stored);
    return stored;
  }

  /** Loaded on first use, so an offline-only process never reads the recording. */
  #replayProvider(): LlmProvider {
    if (this.#replay === undefined) this.#replay = recordingReplay(REPO_ROOT);
    if (this.#replay === null) {
      throw new RecordingUnavailableError("no model recording is committed under fixtures/agent-recording");
    }
    return this.#replay;
  }

  get(runId: string): StoredRun | undefined {
    return this.#runs.get(runId);
  }
}
