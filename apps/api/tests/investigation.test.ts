import { describe, expect, it } from "vitest";

import { replayProvider } from "@assay/llm";

import { createApp } from "../src/index.js";
import type { Investigation } from "../src/investigation.js";
import { RunRegistry } from "../src/registry.js";
import { MODEL, faithful, recorder, spans } from "./stand-in-model.js";

/**
 * `GET /runs/:id/investigation`, with a stand-in model in place of the
 * committed recording so no test depends on one being present.
 */

const start = (llm_provider: string, dataset: string) =>
  ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataset, llm_provider }),
  }) as const;

async function runOf(app: ReturnType<typeof createApp>, mode: string, dataset = "demo-narrations") {
  const created = await app.request("/runs", start(mode, dataset));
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
  it("shows each narration the engine searched and the decision it led to", async () => {
    const app = createApp({ registry: new RunRegistry({ replay: null }) });
    const { run_id, body } = await runOf(app, "offline");

    expect(body.run_id).toBe(run_id);
    expect(body.model_calls).toEqual({ asked: 0, accepted: 0, fallback: 0 });
    expect(body.steps.map((s) => s.kind)).toEqual(Array(8).fill("ANCHOR"));
    expect(body.steps.map((s) => s.seq)).toEqual([...body.steps.map((s) => s.seq)].sort((a, b) => a - b));
    for (const step of body.steps) {
      expect(step.actor).toMatchObject({ type: "deterministic", component: "engine.s1_offline_reader" });
      expect(step.call).toBeNull();
      expect(step.narration).toEqual(expect.any(String));
      expect(step.subjects.map((x) => x.state)).toEqual(["RECONCILED", "RECONCILED"]);
    }
    expect(reconciledBankLines(body)).toBe(8);
  });

  it("a model attached to the run is never asked to read, and changes nothing", async () => {
    const offline = await runOf(createApp({ registry: new RunRegistry({ replay: null }) }), "offline");
    for (const answer of [faithful, spans]) {
      const replayed = await runOf(createApp({ registry: new RunRegistry({ replay: recorder(answer) }) }), "replay");
      expect(replayed.body.model_calls.asked).toBe(0);
      expect(replayed.body.steps).toEqual(offline.body.steps);
    }
  });

  it("a keyless replay of a recording is the recorded run, step for step", async () => {
    const cache = new Map<string, unknown>();
    const recorded = await runOf(createApp({ registry: new RunRegistry({ replay: recorder(faithful, cache) }) }), "replay", "demo-500");
    const replay = replayProvider({ cache, recordedProvider: "gemini", recordedModelId: MODEL, strict: true });
    const replayed = await runOf(createApp({ registry: new RunRegistry({ replay }) }), "replay", "demo-500");
    const chainFacts = (inv: Investigation) => inv.steps.map((s) => ({ ...s, call: null }));

    // demo-500's one model call is its probe proposal; a strict replay answers
    // it from the cache, so the run, its id and its steps are the recording's.
    expect(recorded.body.model_calls.asked).toBe(1);
    expect(replayed.run_id).toBe(recorded.run_id);
    expect(replayed.body.model_calls).toEqual(recorded.body.model_calls);
    expect(chainFacts(replayed.body)).toEqual(chainFacts(recorded.body));
  });

  it("refuses replay when no recording is committed", async () => {
    const app = createApp({ registry: new RunRegistry({ replay: null }) });
    const response = await app.request("/runs", start("replay", "demo-narrations"));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe("recording_unavailable");
  });

  it("answers 404 for a run it does not hold", async () => {
    const response = await createApp().request("/runs/run_unknown/investigation");
    expect(response.status).toBe(404);
  });
});
