import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { EXPLAIN_PROMPTS } from "../src/explain/config.js";
import { GeminiProvider, type GeminiTransport } from "../src/explain/gemini.js";
import { recordExplanations } from "../src/recorded-explanations/record.js";
import {
  EXPLAIN_RECORDING_DIR,
  NOT_RECORDED,
  recordedExplainer,
  type RecordedExplainer,
} from "../src/recorded-explanations/recording.js";
import { buildSnapshot } from "../src/snapshot/snapshot.js";

/**
 * The hosted demo's recorded explanations: what `explain:record` keeps is what
 * `web:snapshot` asks for, a replayed answer is checked like a live one, and a
 * decision with no recorded answer says so rather than inventing one.
 */

const DATASET = "demo-razorpay";
const MODEL = "gemini-test";

/** Prose with no figure and no identifier, so every check passes. */
const ANSWER = {
  summary: "ASSAY could not tell which settlement this bank credit belongs to, so it held it for review.",
  why: ["Two settlements match the credit equally well.", "The credit carries no reference to choose between them."],
  risk: "The value stays in Suspense until a person decides, so the period cannot close.",
  next_step: "Ask the bank for the credit's reference and allocate it by hand.",
};

function model(answer: () => unknown): { provider: GeminiProvider; calls: () => number } {
  let calls = 0;
  const client: GeminiTransport = {
    generateContent: (() => {
      calls += 1;
      return Promise.resolve({ text: JSON.stringify(answer()) });
    }) as never,
  };
  const provider = new GeminiProvider({
    apiKey: "unused",
    modelId: MODEL,
    prompts: EXPLAIN_PROMPTS,
    maxTokens: 512,
    timeoutMs: 1000,
    client,
  });
  return { provider, calls: () => calls };
}

const roots: string[] = [];
function freshRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "assay-explain-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const record = (root: string, live: GeminiProvider): ReturnType<typeof recordExplanations> =>
  recordExplanations({ root, live, datasets: [DATASET], minIntervalMs: 0, sleep: () => Promise.resolve() });

async function explanations(ready: RecordedExplainer): Promise<Array<{ status: string; provider: unknown; failure: unknown }>> {
  if (ready.status !== "ready") throw new Error(`recording is ${ready.status}`);
  const files = await buildSnapshot(createApp({ explainProvider: ready.provider }), [DATASET]);
  return [...files].filter(([key]) => key.endsWith("/explain")).map(([, f]) => f.body as never);
}

describe("explain:record", () => {
  it("records every explanation the demo opens, then asks for none on a second run", async () => {
    const root = freshRoot();
    const live = model(() => ANSWER);
    const first = await record(root, live.provider);
    expect(first).toEqual({ ok: true, total: 2, pending: 2, kept: 2, missing: 0 });
    expect(live.calls()).toBe(2);

    const again = model(() => ANSWER);
    expect(await record(root, again.provider)).toEqual({ ok: true, total: 2, pending: 0, kept: 0, missing: 0 });
    expect(again.calls()).toBe(0);
  });

  it("keeps nothing and writes no manifest when every call fails", async () => {
    const root = freshRoot();
    const failing: GeminiTransport = {
      generateContent: (() => Promise.reject(Object.assign(new Error("quota"), { status: 403 }))) as never,
    };
    const live = new GeminiProvider({
      apiKey: "unused", modelId: MODEL, prompts: EXPLAIN_PROMPTS, maxTokens: 512, timeoutMs: 1000, client: failing,
    });
    const result = await record(root, live);
    expect(result).toEqual({ ok: true, total: 2, pending: 2, kept: 0, missing: 2 });
    expect(existsSync(join(root, EXPLAIN_RECORDING_DIR))).toBe(false);
  });

  it("refuses to add another model's answers to a recording", async () => {
    const root = freshRoot();
    await record(root, model(() => ANSWER).provider);
    const other = new GeminiProvider({
      apiKey: "unused", modelId: "gemini-other", prompts: EXPLAIN_PROMPTS, maxTokens: 512, timeoutMs: 1000,
      client: { generateContent: (() => Promise.resolve({ text: JSON.stringify(ANSWER) })) as never },
    });
    const result = await record(root, other);
    expect(result.ok).toBe(false);
  });
});

describe("the recording, replayed for the hosted demo", () => {
  it("serves each recorded answer through the same checks, labelled as replayed", async () => {
    const root = freshRoot();
    await record(root, model(() => ANSWER).provider);
    const bodies = await explanations(recordedExplainer(root));
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body.status).toBe("ok");
      expect(body.provider).toMatchObject({ provider: "replay", model_id: MODEL, requires_network: false });
    }
  });

  it("shows a recorded answer that the checks reject as rejected, not as an explanation", async () => {
    const root = freshRoot();
    await record(root, model(() => ({ ...ANSWER, summary: "ASSAY held 99,999 rupees for review." })).provider);
    for (const body of await explanations(recordedExplainer(root))) expect(body.status).toBe("rejected");
  });

  it("says plainly when a decision has no recorded answer", async () => {
    const root = freshRoot();
    await record(root, model(() => ANSWER).provider);
    const dir = join(root, EXPLAIN_RECORDING_DIR);
    const entry = readdirSync(dir).find((name) => name !== "manifest.json");
    rmSync(join(dir, entry ?? ""));
    const bodies = await explanations(recordedExplainer(root));
    expect(bodies.filter((b) => b.status === "ok")).toHaveLength(1);
    expect(bodies.find((b) => b.status === "unavailable")?.failure).toEqual(NOT_RECORDED);
  });

  it("is absent with no recording, and stale when the prompt text moved", async () => {
    const root = freshRoot();
    expect(recordedExplainer(root).status).toBe("absent");
    await record(root, model(() => ANSWER).provider);
    writeFileSync(
      join(root, EXPLAIN_RECORDING_DIR, "manifest.json"),
      JSON.stringify({ provider: "gemini", model_id: MODEL, prompts_sha256: "0".repeat(64) }),
    );
    expect(recordedExplainer(root)).toEqual({ status: "stale", modelId: MODEL });
  });
});

describe("the committed recording", () => {
  it("still matches the prompt text, so the demo does not quietly drop its explanations", () => {
    const root = join(import.meta.dirname, "..", "..", "..");
    const committed = recordedExplainer(root);
    // Absent until the first `pnpm run explain:record` is committed.
    expect(committed.status).not.toBe("stale");
  });
});
