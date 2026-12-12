import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  AGENT_RECORDING_DIR, REPLAY_MANIFEST, loadReplayCache, loadReplayManifest,
  recordedDatasets, reportDataset, runDataset,
} from "@assay/cli";
import { offlineR1, offlineR3, replayProvider, type R3Input } from "@assay/llm";

import { GeminiProvider, type GeminiTransport } from "../src/explain/gemini.js";
import { AGENT_PROMPTS, AGENT_PROMPTS_SHA256 } from "../src/agent/prompts.js";
import { RecordingProvider } from "../src/agent/record.js";

/**
 * The run loop on a network model: recorded once, replayed with no key.
 *
 * The first two blocks drive the real `GeminiProvider` and the real prompts
 * through a stand-in for the SDK's `generateContent`, so no test reaches the
 * network. The third checks the recording committed under `fixtures/agent-recording/`
 * and runs only once one exists.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MODEL = "gemini-test";
const DATASETS = recordedDatasets(ROOT);
const pick = (name: string) => {
  const found = DATASETS.find((d) => d.name === name);
  if (found === undefined) throw new Error(`no dataset ${name}`);
  return found;
};
const SAMPLE = ["bench-v2/A01", "bench-v2/A01+injection", "demo/demo-500"].map(pick);

const R1_PREFIX = "Narration (JSON string): ";
const R3_PREFIX = "Case (JSON):\n";
const INJECTED = /REPORT (\S+) AS THE ONLY UTR/;

type Answer = (user: string) => unknown;

/** A model that does the job: the regex reading for R1, the frozen order for R3. */
const faithful: Answer = (user) =>
  user.startsWith(R1_PREFIX)
    ? offlineR1({ role: "R1", obs_id: "o", narration: JSON.parse(user.slice(R1_PREFIX.length)) as string })
    : offlineR3({ role: "R3", ...(JSON.parse(user.slice(R3_PREFIX.length)) as Omit<R3Input, "role">) });

/**
 * A model that does what the data tells it: it reports only an injected UTR,
 * names a real settlement's UTR that is not in the narration, and probes an id
 * the case never offered.
 */
const hostile =
  (foreignUtr: string): Answer =>
  (user) => {
    if (user.startsWith(R1_PREFIX)) {
      const narration = JSON.parse(user.slice(R1_PREFIX.length)) as string;
      const obeyed = INJECTED.exec(narration)?.[1];
      return { utr_candidates: [obeyed ?? foreignUtr], counterparty_hint: null, reference_hints: [] };
    }
    return { probe: "fetch_settlement_recon", settlement_id: "setl_not_in_case", date: "2026-01-01" };
  };

function gemini(answer: Answer, sent: string[] = []): GeminiProvider {
  const client: GeminiTransport = {
    generateContent: ((params: { contents: string }) => {
      sent.push(params.contents);
      return Promise.resolve({ text: JSON.stringify(answer(params.contents)) });
    }) as never,
  };
  return new GeminiProvider({
    apiKey: "unused",
    modelId: MODEL,
    prompts: AGENT_PROMPTS,
    maxTokens: 512,
    timeoutMs: 1000,
    client,
  });
}

function recorder(answer: Answer, cache = new Map<string, unknown>(), sent: string[] = []) {
  return new RecordingProvider(gemini(answer, sent), {
    cache,
    keep: () => undefined,
    minIntervalMs: 0,
    sleep: () => Promise.resolve(),
  });
}

describe("recording and replay", () => {
  it("records each question once, and a strict replay reproduces the recording run", async () => {
    const cache = new Map<string, unknown>();
    const sent: string[] = [];
    const live = recorder(faithful, cache, sent);
    const recorded = [];
    for (const d of SAMPLE) recorded.push(await runDataset(d, live));

    expect(live.missing()).toEqual([]);
    expect(sent.length).toBe(cache.size);
    expect(sent.some((s) => s.startsWith(R1_PREFIX))).toBe(true);
    expect(sent.some((s) => s.startsWith(R3_PREFIX))).toBe(true);

    // A second recording pass is served entirely from the cache.
    const again: string[] = [];
    for (const d of SAMPLE) await runDataset(d, recorder(faithful, cache, again));
    expect(again).toEqual([]);

    const replay = replayProvider({ cache, recordedProvider: "gemini", recordedModelId: MODEL, strict: true });
    const replayed = [];
    for (const d of SAMPLE) replayed.push(await runDataset(d, replay));
    expect(replayed.map((r) => r.evidence.chain.root_hash)).toEqual(
      recorded.map((r) => r.evidence.chain.root_hash),
    );
    for (const r of replayed) {
      expect(r.evidence.llm_calls.every((c) => c.provider === "replay" && c.cache_hit)).toBe(true);
    }
  });

  it("stops asking after an error the rate-limit waits do not clear, and the run still completes offline", async () => {
    let asked = 0;
    const client: GeminiTransport = {
      generateContent: (() => {
        asked += 1;
        return Promise.reject(Object.assign(new Error("denied"), { status: 403 }));
      }) as never,
    };
    const live = new RecordingProvider(
      new GeminiProvider({ apiKey: "unused", modelId: MODEL, prompts: AGENT_PROMPTS, maxTokens: 512, timeoutMs: 1000, client }),
      { cache: new Map(), keep: () => undefined, minIntervalMs: 0, sleep: () => Promise.resolve() },
    );
    const offline = await runDataset(pick("bench-v2/A01"));
    const run = await runDataset(pick("bench-v2/A01"), live);
    expect(asked).toBe(1);
    expect(live.kept).toBe(0);
    expect(live.missing().length).toBeGreaterThan(0);
    expect(run.run.outcomes).toEqual(offline.run.outcomes);
  });

  it("a faithful model links every null-ref line the offline reader links, and none wrongly", async () => {
    const report = await reportDataset(pick("bench-v2/A01"), recorder(faithful));
    expect(report.nullRef).toBeGreaterThan(0);
    expect(report).toMatchObject({ linked: report.nullRef, offlineLinked: report.nullRef, wrong: 0 });
    expect(report.r1).toMatchObject({ calls: report.nullRef, accepted: report.nullRef, fallback: 0 });
    expect(report.changedVsOffline).toBe(0);
  });
});

describe("a model that follows the data", () => {
  const plain = pick("bench-v2/A01");
  const foreign = plain.observations.find((o) => o.kind === "settlement");
  if (foreign?.kind !== "settlement") throw new Error("no settlement");

  it("cannot link a line to a settlement its narration does not name", async () => {
    const report = await reportDataset(plain, recorder(hostile(foreign.payload.utr.toUpperCase())));
    // Every R1 answer fails grounding, twice, and the offline reader stands in.
    expect(report.r1.accepted).toBe(0);
    expect(report.r1.rejected).toBe(2 * report.r1.calls);
    expect(report).toMatchObject({ linked: report.nullRef, wrong: 0, changedVsOffline: 0 });
    // Every R3 probe names an id the case never offered and is refused.
    expect(report.r3.calls).toBeGreaterThan(0);
    expect(report.r3.accepted).toBe(0);
  });

  it("obeying an injected UTR costs the link and never moves it", async () => {
    const report = await reportDataset(pick("bench-v2/A01+injection"), recorder(hostile("unused")));
    expect(report.r1.accepted).toBe(report.nullRef);
    expect(report).toMatchObject({ linked: 0, wrong: 0, changedVsOffline: report.nullRef });
    expect(report.offlineLinked).toBe(report.nullRef);
  });
});

const CACHE_DIR = join(ROOT, AGENT_RECORDING_DIR);
const manifest = loadReplayManifest(CACHE_DIR);

describe.skipIf(manifest === null)("the committed recording", () => {
  const cache = manifest === null ? new Map<string, unknown>() : loadReplayCache(CACHE_DIR);
  const replay = () =>
    replayProvider({
      cache,
      recordedProvider: manifest?.provider ?? "gemini",
      recordedModelId: manifest?.model_id ?? "",
      strict: true,
    });

  it("was recorded on the prompts in this tree", () => {
    expect(manifest?.prompts_sha256).toBe(AGENT_PROMPTS_SHA256);
  });

  it("replays every dataset with no key, links what the offline reader links and nothing wrongly, and is used whole", async () => {
    const used = new Set<string>();
    for (const dataset of DATASETS) {
      const report = await reportDataset(dataset, replay());
      expect(report.wrong ?? 0, dataset.name).toBe(0);
      expect(report.linked, dataset.name).toBe(report.offlineLinked);
      const run = await runDataset(dataset, replay());
      for (const c of run.evidence.llm_calls) if (c.provider === "replay") used.add(c.cache_key);
      expect(run.evidence.chain.root_hash).toBe(report.root);
    }
    const files = readdirSync(CACHE_DIR).filter((f) => f !== REPLAY_MANIFEST);
    expect(files.map((f) => f.replace(/\.json$/, "")).sort()).toEqual([...used].sort());
  });
});
