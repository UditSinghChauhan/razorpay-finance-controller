import { describe, expect, it } from "vitest";

import { replayProvider } from "@assay/llm";

import { createApp } from "../src/index.js";
import type { Investigation } from "../src/investigation.js";
import { RunRegistry } from "../src/registry.js";
import { MODEL, faithful, recorder, spans } from "./stand-in-model.js";

/**
 * `GET /runs/:id/investigation` over the narrated demo statement, with a
 * stand-in model in place of the committed recording so no test depends on
 * one being present.
 */

const start = (llm_provider: string) =>
  ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataset: "demo-narrations", llm_provider }),
  }) as const;

async function runOf(app: ReturnType<typeof createApp>, mode: string) {
  const created = await app.request("/runs", start(mode));
  expect(created.status).toBe(201);
  const { run_id, llm_provider } = (await created.json()) as { run_id: string; llm_provider: string };
  const read = await app.request(`/runs/${run_id}/investigation`);
  expect(read.status).toBe(200);
  return { run_id, llm_provider, body: (await read.json()) as Investigation };
}

const reconciledBankLines = (inv: Investigation) =>
  new Set(
    inv.steps.flatMap((s) => s.subjects.filter((x) => x.obs_id.startsWith("obs_bankline") && x.state === "RECONCILED").map((x) => x.obs_id)),
  ).size;

describe("the investigation timeline", () => {
  it("shows each narration the model read, the call it cites and the decision it led to", async () => {
    const app = createApp({ registry: new RunRegistry({ replay: recorder(spans) }) });
    const { run_id, llm_provider, body } = await runOf(app, "replay");

    expect(llm_provider).toBe("replay");
    expect(body.run_id).toBe(run_id);
    expect(body.model_calls).toEqual({ asked: 8, accepted: 8, fallback: 0 });
    expect(body.steps.map((s) => s.kind)).toEqual(Array(8).fill("ANCHOR"));
    expect(body.steps.map((s) => s.seq)).toEqual([...body.steps.map((s) => s.seq)].sort((a, b) => a - b));
    for (const step of body.steps) {
      expect(step.actor).toMatchObject({ type: "llm", component: "llm.r1_parse_narration" });
      expect(step.call).toMatchObject({ role: "R1_parse_narration", outcome: "accepted" });
      expect(step.narration).toEqual(expect.any(String));
      expect(step.subjects.map((x) => x.state)).toEqual(["RECONCILED", "RECONCILED"]);
    }
    expect(reconciledBankLines(body)).toBe(8);
  });

  it("an offline run reads the same statement with no model and reconciles fewer lines", async () => {
    const app = createApp({ registry: new RunRegistry({ replay: null }) });
    const offline = await runOf(app, "offline");
    expect(offline.body.model_calls.asked).toBe(0);
    expect(offline.body.steps.every((s) => s.call === null || s.call.provider === "offline")).toBe(true);
    expect(reconciledBankLines(offline.body)).toBeLessThan(8);
  });

  it("a model no better than the offline reader changes nothing the offline run decided", async () => {
    const faithfulRun = await runOf(createApp({ registry: new RunRegistry({ replay: recorder(faithful) }) }), "replay");
    const offline = await runOf(createApp({ registry: new RunRegistry({ replay: null }) }), "offline");
    expect(reconciledBankLines(faithfulRun.body)).toBe(reconciledBankLines(offline.body));
  });

  it("a keyless replay of the recording is the recorded run, step for step", async () => {
    const cache = new Map<string, unknown>();
    const recorded = await runOf(createApp({ registry: new RunRegistry({ replay: recorder(spans, cache) }) }), "replay");
    const replay = replayProvider({ cache, recordedProvider: "gemini", recordedModelId: MODEL, strict: true });
    const replayed = await runOf(createApp({ registry: new RunRegistry({ replay }) }), "replay");
    const chainFacts = (inv: Investigation) => inv.steps.map((s) => ({ ...s, call: null }));

    expect(replayed.run_id).toBe(recorded.run_id);
    expect(chainFacts(replayed.body)).toEqual(chainFacts(recorded.body));
    expect(replayed.body.steps.every((s) => s.call?.cache_hit === true)).toBe(true);
  });

  it("refuses replay when no recording is committed", async () => {
    const app = createApp({ registry: new RunRegistry({ replay: null }) });
    const response = await app.request("/runs", start("replay"));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe("recording_unavailable");
  });

  it("answers 404 for a run it does not hold", async () => {
    const response = await createApp().request("/runs/run_unknown/investigation");
    expect(response.status).toBe(404);
  });
});
