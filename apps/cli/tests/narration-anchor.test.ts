import { describe, expect, it } from "vitest";

import { anchor } from "@assay/engine";
import type { RunConfig } from "@assay/eval";
import { BENCH_V2_FAMILY_IDS, DECLARED_SEEDS, generateFamily } from "@assay/generator";
import { offlineR1 } from "@assay/llm";

import { runAssayComposedFull } from "../src/index.js";

/**
 * `R1` wired into `S1` (`ARCHITECTURE.md §5`): a bank line with no `bank_ref`
 * anchors on the UTR its quarantined narration names.
 *
 * Every bench-v2 family at a test seed in no `§6.1` block, so this measures
 * nothing that is sealed. Two things are pinned. Against the generator's ground
 * truth, every link the narration path adds is the true one. Through the whole
 * pipeline, those bank lines leave `EXCEPTION` and nothing on the settlement
 * side moves.
 */

const SEED = 7001;
if (DECLARED_SEEDS.includes(SEED)) throw new Error(`narration-anchor: ${String(SEED)} is a declared §6.1 seed.`);

const config: RunConfig = Object.freeze({ llm_mode: "offline", strict_replay: false, split: "train", seed: SEED });

describe.each(BENCH_V2_FAMILY_IDS)("%s", (familyId) => {
  const family = generateFamily(familyId, SEED);
  const narrations = new Map(
    family.untrusted_text.filter((u) => u.field === "narration").map((u) => [u.obs_id as string, u.raw]),
  );
  const nullRef = family.observations.filter((o) => o.kind === "bank_line" && o.payload.bank_ref === null);
  const nullRefIds = new Set<string>(nullRef.map((o) => o.obs_id));

  it("adds one AN2 link per null-ref line, each the one ground truth names", () => {
    const candidates = new Map(
      nullRef.map((o) => {
        const narration = narrations.get(o.obs_id) ?? "";
        return [o.obs_id as string, offlineR1({ role: "R1", obs_id: o.obs_id, narration }).utr_candidates];
      }),
    );
    const byObsId = new Map(family.observations.map((o) => [o.obs_id as string, o]));
    const truth = new Map(family.ground_truth.bank_mappings.map((m) => [m.bank_line_id, m.settlement_ids]));

    const added = anchor(family.observations, candidates).links.filter(
      (l) => l.anchor === "AN2" && nullRefIds.has(l.target_obs_id),
    );
    expect(nullRef.length).toBeGreaterThan(0);
    expect(added).toHaveLength(nullRef.length);
    for (const link of added) {
      const bank = byObsId.get(link.target_obs_id);
      const settlement = byObsId.get(link.source_obs_id);
      if (bank?.kind !== "bank_line" || settlement?.kind !== "settlement") throw new Error("not an AN2 pair");
      expect(truth.get(bank.payload.bank_line_id)).toEqual([settlement.payload.id]);
    }
  });

  it("moves those bank lines out of EXCEPTION and leaves every other outcome as it was", async () => {
    const without = await runAssayComposedFull({ observations: family.observations, config }, { agentId: "ASSAY" });
    const withText = await runAssayComposedFull(
      { observations: family.observations, config },
      { agentId: "ASSAY", narrations },
    );
    const stateOf = (run: typeof without): Map<string, string> =>
      new Map(run.run.outcomes.map((o) => [o.obs_id as string, o.state]));
    const before = stateOf(without);
    const after = stateOf(withText);

    for (const id of nullRefIds) {
      expect(before.get(id)).toBe("EXCEPTION");
      expect(after.get(id)).toBe("RECONCILED");
    }
    for (const [id, state] of before) if (!nullRefIds.has(id)) expect(after.get(id)).toBe(state);

    // The engine reads every narration here itself: no R1 call is made, and
    // each ANCHOR event names the deterministic reader, not a model.
    expect(withText.evidence.llm_calls.some((c) => c.role === "R1_parse_narration")).toBe(false);
    const anchors = withText.evidence.chain.events.filter((e) => e.kind === "ANCHOR");
    expect(anchors).toHaveLength(nullRef.length);
    for (const e of anchors) expect(e.actor).toMatchObject({ type: "deterministic", component: "engine.s1_offline_reader" });
  });
});
