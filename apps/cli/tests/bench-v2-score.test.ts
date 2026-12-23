import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { BENCH_V2_BLOCKS } from "@assay/generator";

import { encodeJsonl } from "../src/artifacts/jsonl.js";
import { BENCH_V2_ARMS, benchV2Report, scoreBenchV2Block, type BenchV2BlockScore } from "../src/bench-v2/score.js";

/**
 * The bench-v2 scoring run at test seed 7001: machinery, not evidence.
 *
 * 7001 is a registered test seed that informed the predictions
 * (`docs/BENCH_V2_PREREGISTRATION.md §2.3`), so seal gate G-F refuses any report
 * that holds it. What is pinned is that one seed through the real generator,
 * oracle, documented model and all six arms produces the per-seed shape `§2.4`
 * and `§5` derive, and that each abstention is counted once, in its own family.
 */

const SEED = 7001;
const scores = new Map<string, BenchV2BlockScore>();

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "bench-v2-score-"));
  for (const block of BENCH_V2_BLOCKS) {
    const score = await scoreBenchV2Block({
      block,
      seeds: [SEED],
      encodeJsonl,
      writeReconReport: (seed, jsonl) => {
        const path = join(dir, `recon_report_${block.block}_${String(seed)}.jsonl`);
        writeFileSync(path, jsonl);
        return path;
      },
    });
    scores.set(block.block, score);
  }
}, 300_000);

const block = (id: "P" | "S"): BenchV2BlockScore => {
  const s = scores.get(id);
  if (s === undefined) throw new Error(`block ${id} was not scored`);
  return s;
};
const metric = (s: BenchV2BlockScore, agent: string, id: string) => {
  const row = s.headline.find((h) => h.agent === agent);
  const m = row?.metrics.find((x) => x.id === id);
  if (row === undefined || m === undefined) throw new Error(`${agent} ${id} missing`);
  return m;
};
const counts = (s: BenchV2BlockScore, cls: string) => s.units.reduce((n, u) => n + (u.documented_counts[cls] ?? 0), 0);

describe("one seed's populations are §2.4's", () => {
  it("block P: T 15, D 3, I 6, S 12, X 0", () => {
    const p = block("P");
    expect(p.units.map((u) => u.family)).toEqual(["A01", "A02", "A03", "A04", "B01"]);
    expect([counts(p, "TRULY_AMBIGUOUS"), counts(p, "DISCRIMINABLE"), counts(p, "IMMATERIAL"), counts(p, "SINGLE")]).toEqual([15, 3, 6, 12]);
    expect(counts(p, "SEARCH_BOUND_ORACLE")).toBe(0);
  });

  it("block S: T 6, D 0, I 6, S 12, X 3", () => {
    const s = block("S");
    expect([counts(s, "TRULY_AMBIGUOUS"), counts(s, "DISCRIMINABLE"), counts(s, "IMMATERIAL"), counts(s, "SINGLE")]).toEqual([6, 0, 6, 12]);
    expect(counts(s, "SEARCH_BOUND_ORACLE")).toBe(3);
  });
});

describe("the arms behave as §5 predicts at this seed", () => {
  it("ASSAY abstains on every TA and every A04 S2 target, on no single, all on EVIDENCE_TIE", () => {
    const p = block("P");
    expect(metric(p, "ASSAY", "M-A")).toMatchObject({ numerator: 15, denominator: 15 });
    expect(metric(p, "ASSAY", "M-B")).toMatchObject({ numerator: 3, denominator: 3 });
    expect(metric(p, "ASSAY", "M-C")).toMatchObject({ numerator: 15, denominator: 18 });
    expect(metric(p, "ASSAY", "M-G")).toMatchObject({ numerator: 0, denominator: 12 });
    expect(p.headline.find((h) => h.agent === "ASSAY")?.reason_mix).toEqual([{ reason: "EVIDENCE_TIE", count: 18 }]);
  });

  it("A1-NOVALIDATE and A3-NOLLM are ASSAY on every line, offline", () => {
    for (const id of ["P", "S"] as const) {
      const s = block(id);
      const of = (agent: string) => s.headline.find((h) => h.agent === agent)?.metrics;
      expect(of("A1-NOVALIDATE")).toEqual(of("ASSAY"));
      expect(of("A3-NOLLM")).toEqual(of("ASSAY"));
    }
  });

  it("ASSAY-PROBE resolves every A04 S2 with one probe per settlement, and still abstains on every TA target", () => {
    const p = block("P");
    expect(metric(p, "ASSAY-PROBE", "M-A")).toMatchObject({ numerator: 15, denominator: 15 });
    expect(metric(p, "ASSAY-PROBE", "M-B")).toMatchObject({ numerator: 0, denominator: 3 });
    expect(metric(p, "ASSAY-PROBE", "M-C")).toMatchObject({ numerator: 15, denominator: 15 });
    expect(p.probes_spent["ASSAY-PROBE"]).toBe(18);
    expect(block("S").probes_spent["ASSAY-PROBE"]).toBe(6);
    for (const arm of BENCH_V2_ARMS.filter((a) => a !== "ASSAY-PROBE")) expect(p.probes_spent[arm]).toBe(0);
  });

  it("B0-IDONLY never abstains; A2-NOABSTAIN's M-D is computed against ASSAY's held targets", () => {
    const p = block("P");
    expect(metric(p, "B0-IDONLY", "M-A")).toMatchObject({ numerator: 0, denominator: 15 });
    const a2 = p.headline.find((h) => h.agent === "A2-NOABSTAIN")?.forced_choice_harm;
    expect(a2?.held_targets).toBe(15);
    expect(a2?.value_paise).not.toBeNull();
  });
});

describe("the tally", () => {
  it("counts each abstention once, in its own family: the families sum to OVERALL", () => {
    for (const id of ["P", "S"] as const) {
      const s = block(id);
      for (const arm of BENCH_V2_ARMS) {
        const rows = s.by_family.filter((r) => r.agent === arm);
        const overall = rows.find((r) => r.population === "OVERALL");
        const families = rows.filter((r) => r.population !== "OVERALL");
        for (const m of overall?.metrics ?? []) {
          const sum = families.reduce((n, r) => n + (r.metrics.find((x) => x.id === m.id)?.numerator ?? 0), 0);
          expect(sum, `${id} ${arm} ${m.id}`).toBe(m.numerator);
        }
      }
    }
  });

  it("emits the report shape the seal script reads", () => {
    const report = benchV2Report([block("P"), block("S")]) as {
      benchmark: string;
      units: { block: string; seed: number }[];
      headline: { block: string; agent: string; population: string }[];
    };
    expect(report.benchmark).toBe("bench-v2");
    expect(report.units).toHaveLength(9);
    expect(report.headline.map((h) => `${h.block}:${h.agent}:${h.population}`)).toEqual(
      ["P", "S"].flatMap((b) => BENCH_V2_ARMS.map((a) => `${b}:${a}:OVERALL`)),
    );
  });
});

describe("the scoring entry point", () => {
  it("refuses without exactly one mode, or --verify with no report to reproduce, and scores nothing", async () => {
    const { benchV2Score } = await import("../src/bench-v2/command.js");
    const lines: string[] = [];
    const root = mkdtempSync(join(tmpdir(), "bench-v2-entry-"));
    for (const argv of [[], ["--corpus", "--seeds", "1-2"], ["--corpus", "--verify"], ["--seeds", "1-2"], ["--verify"]]) {
      expect(await benchV2Score({ argv, out: (l) => lines.push(l), root })).toBe(1);
    }
    expect(lines.every((l) => !l.startsWith("block"))).toBe(true);
  });

  it("never scores the corpus twice: an existing corpus report refuses the run", async () => {
    const { benchV2Score, CORPUS_REPORT } = await import("../src/bench-v2/command.js");
    const { mkdirSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "bench-v2-entry-"));
    mkdirSync(dirname(join(root, CORPUS_REPORT)), { recursive: true });
    writeFileSync(join(root, CORPUS_REPORT), "{}");
    const lines: string[] = [];
    expect(await benchV2Score({ argv: ["--corpus"], out: (l) => lines.push(l), root })).toBe(1);
    expect(lines.join("\n")).toContain("scored once and never overwritten");
  });
});
