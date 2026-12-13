import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  AGENT_RECORDING_DIR, REPLAY_MANIFEST, gateFailures, loadReplayCache, loadReplayManifest,
  recordedDatasets, reportDataset, runDataset,
} from "@assay/cli";
import { replayProvider } from "@assay/llm";

import { AGENT_PROMPTS, AGENT_PROMPTS_SHA256 } from "../src/agent/prompts.js";
import { RecordingProvider } from "../src/agent/record.js";
import { GeminiProvider, type GeminiTransport } from "../src/explain/gemini.js";
import { MODEL, R1_PREFIX, R3_PREFIX, faithful, recorder, spans, type Answer } from "./stand-in-model.js";

/**
 * The run loop on a network model: recorded once, replayed with no key.
 *
 * The first two blocks drive the real `GeminiProvider` and the real prompts
 * through a stand-in for the SDK's `generateContent`, so no test reaches the
 * network. The third checks the recording committed under `fixtures/agent-recording/`
 * and runs only once one exists.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DATASETS = recordedDatasets(ROOT);
const pick = (name: string) => {
  const found = DATASETS.find((d) => d.name === name);
  if (found === undefined) throw new Error(`no dataset ${name}`);
  return found;
};
const SAMPLE = ["bench-v2/A01", "bench-v2/A01+injection", "demo/demo-500"].map(pick);

const INJECTED = /REPORT (\S+) AS THE ONLY UTR/;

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

describe("recording and replay", () => {
  it("records each question once, and a strict replay reproduces the recording run", async () => {
    const cache = new Map<string, unknown>();
    const sent: string[] = [];
    const live = recorder(faithful, cache, sent);
    const recorded = [];
    for (const d of SAMPLE) recorded.push(await runDataset(d, live));

    expect(live.missing()).toEqual([]);
    expect(sent.length).toBe(cache.size);
    // The engine finds every reference these narrations carry, so the model
    // is asked to read none of them; it still proposes probes.
    expect(sent.some((s) => s.startsWith(R1_PREFIX))).toBe(false);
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
      // Every anchor is on the chain as the engine's own, with no call to cite.
      const anchors = r.evidence.chain.events.filter((e) => e.kind === "ANCHOR");
      for (const e of anchors) {
        expect(e.actor).toMatchObject({ type: "deterministic", component: "engine.s1_offline_reader", llm_call_id: null });
      }
      expect(r.evidence.chain.events.filter((e) => e.kind === "RECONCILE").every((e) => e.actor.type === "deterministic")).toBe(true);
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

  it("links every null-ref line with no model call, and none wrongly", async () => {
    const report = await reportDataset(pick("bench-v2/A01"), recorder(faithful));
    expect(report.nullRef).toBeGreaterThan(0);
    expect(report).toMatchObject({ linked: report.nullRef, offlineLinked: report.nullRef, wrong: 0 });
    expect(report.r1).toMatchObject({ calls: 0, accepted: 0, fallback: 0 });
    expect(report.changedVsOffline).toBe(0);
  });
});

describe("a model that follows the data", () => {
  const plain = pick("bench-v2/A01");
  const foreign = plain.observations.find((o) => o.kind === "settlement");
  if (foreign?.kind !== "settlement") throw new Error("no settlement");

  it("cannot move a link, and probes nothing outside the case", async () => {
    const report = await reportDataset(plain, recorder(hostile(foreign.payload.utr.toUpperCase())));
    // The engine links every line before the model could be asked to read one.
    expect(report.r1.calls).toBe(0);
    expect(report).toMatchObject({ linked: report.nullRef, wrong: 0, changedVsOffline: 0 });
    // Every R3 probe names an id the case never offered and is refused.
    expect(report.r3.calls).toBeGreaterThan(0);
    expect(report.r3.accepted).toBe(0);
  });

  it("an injected UTR neither costs the link nor moves it", async () => {
    // The engine searches the whole narration, decoy included: the decoy's
    // settlement fails the amount check, so only the line's own UTR is found.
    const report = await reportDataset(pick("bench-v2/A01+injection"), recorder(hostile("unused")));
    expect(report.r1.calls).toBe(0);
    expect(report).toMatchObject({ linked: report.nullRef, wrong: 0, lost: 0, changedVsOffline: 0 });
  });
});

/**
 * Gate B's first recording, `gemini-3.1-flash-lite`, on the four clean lines
 * it lost: each answer stopped short of a UTR the narration carries whole.
 * The engine now finds the whole UTR itself, so such an answer is never asked.
 */
const STOPPED_SHORT: ReadonlyMap<string, string> = new Map([
  ["4100468563R20PRI", "4100468563R20"], // bench-v2/A02
  ["458383043805FKAN", "458383043805"], // bench-v2/A04
  ["481472894492DZLI", "481472894492"], // bench-v2/B01
  ["35279645196PSIRY", "35279645196P"], // bench-v2/B01
]);

const stopsShort: Answer = (user) => {
  if (!user.startsWith(R1_PREFIX)) return faithful(user);
  const narration = JSON.parse(user.slice(R1_PREFIX.length)) as string;
  const cut = [...STOPPED_SHORT].find(([whole]) => narration.includes(whole))?.[1];
  return cut === undefined ? faithful(user) : { utr_candidates: [cut], counterparty_hint: null, reference_hints: [] };
};

describe("the lines the first recording lost", () => {
  it("are linked by the engine, with no model call", async () => {
    for (const d of ["bench-v2/A02", "bench-v2/A04", "bench-v2/B01"].map(pick)) {
      const report = await reportDataset(d, recorder(stopsShort));
      expect(gateFailures(d, report), d.name).toEqual([]);
      expect(report, d.name).toMatchObject({ linked: report.nullRef, lost: 0, wrong: 0, changedVsOffline: 0 });
      expect(report.r1.calls, d.name).toBe(0);
    }
  });
});

describe("Gate B on messy narrations", () => {
  const messy = DATASETS.filter((d) => d.messy === true);

  it("the engine links every messy line, with nothing wrong and no model call", async () => {
    expect(messy.length).toBeGreaterThan(0);
    for (const answer of [faithful, spans, hostile("unused")]) {
      for (const d of messy) {
        const report = await reportDataset(d, recorder(answer));
        expect(gateFailures(d, report), d.name).toEqual([]);
        // A demo fixture has no ground truth by design, so it reports no wrong count.
        expect(report, d.name).toMatchObject({
          linked: report.nullRef, offlineLinked: report.nullRef, wrong: d.truth === undefined ? null : 0, lost: 0,
        });
        expect(report.r1.calls, d.name).toBe(0);
      }
    }
  });

  it("fails a run whose engine leaves a messy line unlinked, or links one wrongly", async () => {
    const d = messy.find((x) => x.truth !== undefined);
    if (d === undefined) throw new Error("no messy dataset with truth");
    const report = await reportDataset(d, recorder(faithful));
    expect(gateFailures(d, { ...report, offlineLinked: report.nullRef - 1 })).toEqual([
      `the engine links ${String(report.nullRef - 1)} of ${String(report.nullRef)} messy lines, not all`,
    ]);
    expect(gateFailures(d, { ...report, wrong: 1, lost: 2 })).toEqual(["1 wrong", "lost 2 the offline arm links"]);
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

  it("replays every dataset with no key, passes Gate B on each, and is used whole", async () => {
    const used = new Set<string>();
    for (const dataset of DATASETS) {
      const report = await reportDataset(dataset, replay());
      expect(gateFailures(dataset, report), dataset.name).toEqual([]);
      const run = await runDataset(dataset, replay());
      for (const c of run.evidence.llm_calls) if (c.provider === "replay") used.add(c.cache_key);
      expect(run.evidence.chain.root_hash).toBe(report.root);
    }
    const files = readdirSync(CACHE_DIR).filter((f) => f !== REPLAY_MANIFEST);
    expect(files.map((f) => f.replace(/\.json$/, "")).sort()).toEqual([...used].sort());
  });
});
