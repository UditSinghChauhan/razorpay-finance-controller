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
      // Every anchor the model's reading made is on the chain, naming the call
      // and the model that answered it, not the replay that carried it (M67).
      const anchors = r.evidence.chain.events.filter((e) => e.kind === "ANCHOR");
      const r1 = new Set(
        r.evidence.llm_calls.filter((c) => c.role === "R1_parse_narration").map((c) => c.llm_call_id),
      );
      expect(anchors.length > 0).toBe(r1.size > 0);
      for (const e of anchors) {
        expect(e.actor).toMatchObject({ type: "llm", component: "llm.r1_parse_narration", llm_provider: "gemini", model_id: MODEL });
        expect(r1.has(e.actor.llm_call_id as never)).toBe(true);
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

  it("obeying an injected UTR neither costs the link nor moves it", async () => {
    // The decoy fails the amount check, and the offline reading the model's
    // widens still carries the line's own reference.
    const report = await reportDataset(pick("bench-v2/A01+injection"), recorder(hostile("unused")));
    expect(report.r1.accepted).toBe(report.nullRef);
    expect(report).toMatchObject({ linked: report.nullRef, wrong: 0, lost: 0, changedVsOffline: 0 });
  });
});

/**
 * Gate B's recording, `gemini-3.1-flash-lite`, on the four clean lines it lost:
 * each answer stops short of a UTR the offline reader reads whole. Before the
 * fix the accepted answer replaced the offline reading and the link was lost.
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

describe("a model that stops short of a reference", () => {
  const lossy = ["bench-v2/A02", "bench-v2/A04", "bench-v2/B01"].map(pick);

  it("loses no link the offline reader makes, on the recording's own lines", async () => {
    for (const d of lossy) {
      const report = await reportDataset(d, recorder(stopsShort));
      expect(gateFailures(d, report), d.name).toEqual([]);
      expect(report, d.name).toMatchObject({ linked: report.nullRef, lost: 0, wrong: 0, changedVsOffline: 0 });
    }
  });

  it("credits the model only with links its own answer carries", async () => {
    const run = await runDataset(pick("bench-v2/B01"), recorder(stopsShort));
    const anchors = run.evidence.chain.events.filter((e) => e.kind === "ANCHOR");
    const byOffline = anchors.filter((e) => e.actor.component === "engine.s1_offline_reader");
    expect(anchors.length).toBe(20);
    expect(byOffline).toHaveLength(2);
    for (const e of byOffline) expect(e.actor).toMatchObject({ type: "deterministic", llm_call_id: null });
    for (const e of anchors.filter((x) => !byOffline.includes(x))) {
      expect(e.actor).toMatchObject({ type: "llm", llm_provider: "gemini", model_id: MODEL });
    }
  });
});

describe("Gate B on messy narrations", () => {
  const messy = DATASETS.filter((d) => d.messy === true);

  it("the offline reader misses most messy lines and still reads the controls", async () => {
    expect(messy.length).toBeGreaterThan(0);
    for (const d of messy) {
      const report = await reportDataset(d, recorder(faithful));
      expect(report.offlineLinked, d.name).toBeGreaterThan(0);
      expect(report.offlineLinked, d.name).toBeLessThan(report.nullRef / 2);
    }
  });

  it("passes a model that reads split references, with nothing wrong", async () => {
    for (const d of messy) {
      const report = await reportDataset(d, recorder(spans));
      expect(gateFailures(d, report), d.name).toEqual([]);
      // A demo fixture has no ground truth by design, so it reports no wrong count.
      expect(report).toMatchObject({ linked: report.nullRef, wrong: d.truth === undefined ? null : 0, lost: 0 });
    }
  });

  it("fails a model that reads no better than the offline reader", async () => {
    for (const d of messy) {
      const report = await reportDataset(d, recorder(faithful));
      expect(gateFailures(d, report).join(), d.name).toMatch(/^recovered 0 of/);
    }
  });

  it("a hostile model links no messy line wrongly", async () => {
    const d = messy[0];
    if (d === undefined) throw new Error("no messy dataset");
    const report = await reportDataset(d, recorder(hostile("unused")));
    expect(report.wrong).toBe(0);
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
