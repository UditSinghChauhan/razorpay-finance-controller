import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { InvestigationTimelineView } from "../src/components/InvestigationTimeline.js";
import type { ApiState, Investigation, InvestigationStep } from "../src/hooks/useAssayApi.js";
import { engineModelUse, ENGINE_MODEL_USE } from "../src/lib/copy.js";

const actor = (llm_provider: string, model_id: string) => ({
  type: "llm",
  component: "llm.r1_parse_narration",
  engine_commit: "spec",
  llm_provider,
  model_id,
  prompt_hash: "h",
  llm_call_id: "call_1",
});

const step = (over: Partial<InvestigationStep> = {}): InvestigationStep => ({
  seq: 0,
  evt_id: "evt_a",
  kind: "ANCHOR",
  ts: 0,
  actor: actor("gemini", "gemini-3.1-flash-lite"),
  call: { role: "R1_parse_narration", provider: "replay", model_id: "gemini-3.1-flash-lite", outcome: "accepted", cache_hit: true },
  narration: "NEFT-6630175-524RW2T6H-<b>RAZORPAY</b>",
  subjects: [
    { obs_id: "obs_bankline00003", entity_id: "bnk_NARR0020000000", decision_id: "dec_1", state: "RECONCILED" },
    { obs_id: "obs_settlement00003", entity_id: "setl_NARR0020000000", decision_id: "dec_2", state: "RECONCILED" },
  ],
  ...over,
});

const ready = (data: Investigation): ApiState<Investigation> => ({ data, loading: false, error: null });
const inv = (steps: InvestigationStep[], asked: number): Investigation => ({
  run_id: "run_1",
  llm_provider: "replay",
  model_calls: { asked, accepted: asked, fallback: 0 },
  steps,
});

describe("the investigation timeline", () => {
  it("shows what the model read, who read it and what each step led to", () => {
    const html = renderToStaticMarkup(<InvestigationTimelineView state={ready(inv([step()], 1))} />);
    expect(html).toContain("Investigation timeline");
    expect(html).toContain("gemini-3.1-flash-lite");
    expect(html).toContain("(recorded)");
    expect(html).toContain("bnk_NARR0020000000");
    expect(html).toContain("badge badge-reconciled");
    expect(html).toContain("still made by the deterministic engine");
  });

  it("renders the narration as text, never as markup", () => {
    const html = renderToStaticMarkup(<InvestigationTimelineView state={ready(inv([step()], 1))} />);
    expect(html).not.toContain("<b>RAZORPAY</b>");
    expect(html).toContain("&lt;b&gt;RAZORPAY&lt;/b&gt;");
  });

  it("names the offline reader as no model", () => {
    const offline = step({ actor: actor("offline", "offline-v1"), call: null });
    const html = renderToStaticMarkup(<InvestigationTimelineView state={ready(inv([offline], 0))} />);
    expect(html).toContain("Offline reader (no model)");
    expect(html).toContain("No model was asked");
  });

  it("names the offline reader when a model ran but only its tokens carried the link", () => {
    const reader = step({
      actor: { ...actor("gemini", "x"), type: "deterministic", component: "engine.s1_offline_reader", llm_provider: null, model_id: null, prompt_hash: null, llm_call_id: null },
      call: null,
    });
    const html = renderToStaticMarkup(<InvestigationTimelineView state={ready(inv([step(), reader], 2))} />);
    expect(html.match(/Offline reader \(no model\)/g)).toHaveLength(1);
    expect(html).toContain("gemini-3.1-flash-lite");
  });

  it("renders nothing for a run that took no investigation step", () => {
    expect(renderToStaticMarkup(<InvestigationTimelineView state={ready(inv([], 0))} />)).toBe("");
  });
});

describe("the model-use line follows the run's mode", () => {
  it("keeps the offline guarantee for offline runs and says what a replay run does", () => {
    expect(engineModelUse("offline")).toBe(ENGINE_MODEL_USE);
    expect(engineModelUse("replay")).toContain("no network or key");
    expect(engineModelUse("replay")).toContain("The engine still makes every decision");
  });
});
