import {
  SEARCH_BOUND,
  benchV2ByFamily,
  benchV2Metrics,
  detachedEntityIds,
  documentedCounts,
  documentedRows,
  entityAmountsPaise,
  settlementValuePaise,
  type AgentInput,
  type AgentRun,
  type BenchV2Report,
  type BenchV2Unit,
  type DocumentedTargetRow,
} from "@assay/eval";
import { aggregateFamilies, generateFamily, type BenchV2Block, type GeneratedFamily } from "@assay/generator";
import { labelAll, oracleContext } from "@assay/oracle";

import { a1Swept } from "../agents/a1.js";
import { runAssayComposedFull, type AssayRunResult } from "../agents/assay.js";
import { b0Agent } from "../agents/b0.js";
import { reconReportExecutor } from "../probe/surface.js";

/**
 * The bench-v2 scoring run (`docs/BENCH_V2_PREREGISTRATION.md §8`): for every
 * seed of a block, generate the block's families as one dataset, label it with
 * the documented model, run the six pre-registered arms over it offline, and
 * tally the seven metrics per family and per block.
 *
 * One dataset per seed (`§2.2`'s 13,135 and 10,502 records), and one unit per
 * `(seed, family)`: each arm's run is restricted to the targets that family's
 * instance owns, so an abstention is counted once, in its own family, and the
 * figures are "tallied per dataset and summed, never pooled by target id" (`§4`).
 *
 * The documented model reads the generator's recon report as a value, in this
 * process, and no agent sees it: `ASSAY-PROBE` reaches the same rows only
 * through `reconReportExecutor`, over the file the caller wrote (`§8` item 3).
 */

export const BENCH_V2_ARMS = Object.freeze([
  "ASSAY",
  "A1-NOVALIDATE",
  "A2-NOABSTAIN",
  "A3-NOLLM",
  "B0-IDONLY",
  "ASSAY-PROBE",
] as const);
export type BenchV2Arm = (typeof BENCH_V2_ARMS)[number];

export interface BenchV2ScoreInput {
  readonly block: BenchV2Block;
  /** The seeds to score; the block's own unless a dry run names test seeds. */
  readonly seeds?: readonly number[];
  /** Writes one seed's recon report and returns the path `ASSAY-PROBE` reads. */
  readonly writeReconReport: (seed: number, jsonl: string) => string;
  readonly encodeJsonl: (rows: readonly unknown[]) => string;
}

export interface BenchV2UnitRow {
  readonly block: "P" | "S";
  readonly seed: number;
  readonly family: string;
  readonly records: number;
  readonly documented_counts: Readonly<Record<string, number>>;
}

export interface BenchV2HeadlineRow extends BenchV2Report {
  readonly block: "P" | "S";
  readonly agent: BenchV2Arm;
}

export interface BenchV2BlockScore {
  readonly units: readonly BenchV2UnitRow[];
  /** One OVERALL row per arm — the rows the seal reads. */
  readonly headline: readonly BenchV2HeadlineRow[];
  /** Per family and OVERALL, per arm — the results table. */
  readonly by_family: readonly BenchV2HeadlineRow[];
  /** Probe calls spent per arm, summed over the block. */
  readonly probes_spent: Readonly<Record<BenchV2Arm, number>>;
}

interface ArmRun {
  readonly run: AgentRun;
  readonly reasons: ReadonlyMap<string, string>;
}

function fromComposed(result: AssayRunResult): ArmRun {
  const reasons = new Map<string, string>();
  for (const d of result.evidence.decisions) {
    if (d.state === "ABSTAINED" && d.certificate !== null) reasons.set(d.entity_id, d.certificate.reason);
  }
  return { run: result.run, reasons };
}

async function runArm(arm: BenchV2Arm, input: AgentInput, reconReportPath: string): Promise<ArmRun> {
  switch (arm) {
    case "ASSAY":
      return fromComposed(await runAssayComposedFull(input, { agentId: "ASSAY" }));
    case "A1-NOVALIDATE":
      return fromComposed(await a1Swept(input, {}));
    case "A2-NOABSTAIN":
      return fromComposed(await runAssayComposedFull(input, { agentId: "A2-NOABSTAIN", commitOnAbstain: true }));
    case "A3-NOLLM":
      return fromComposed(await runAssayComposedFull(input, { agentId: "A3-NOLLM", llmModeOverride: "offline" }));
    case "B0-IDONLY":
      return { run: await b0Agent.run(input), reasons: new Map() };
    case "ASSAY-PROBE":
      return fromComposed(
        await runAssayComposedFull(input, {
          agentId: "ASSAY-PROBE",
          llmModeOverride: "offline",
          probeExecutor: reconReportExecutor(reconReportPath),
        }),
      );
  }
}

/** The settlement and bank-line ids a family instance owns: the targets it can contribute. */
function targetsOf(instance: GeneratedFamily): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const o of instance.observations) {
    if (o.kind === "settlement") ids.add(o.payload.id);
    else if (o.kind === "bank_line") ids.add(o.payload.bank_line_id);
  }
  return ids;
}

/** The part of a whole-dataset run that falls on one family's targets. */
function scoped(run: AgentRun, targets: ReadonlySet<string>): AgentRun {
  return {
    ...run,
    abstentions: run.abstentions.filter((a) => targets.has(a.source_entity_id)),
    allocations: run.allocations.filter((e) => targets.has(e.target_id)),
  };
}

export async function scoreBenchV2Block(input: BenchV2ScoreInput): Promise<BenchV2BlockScore> {
  const { block } = input;
  const units: BenchV2UnitRow[] = [];
  const armUnits = new Map<BenchV2Arm, BenchV2Unit[]>(BENCH_V2_ARMS.map((a) => [a, []]));
  const probes = Object.fromEntries(BENCH_V2_ARMS.map((a) => [a, 0])) as Record<BenchV2Arm, number>;

  for (const seed of input.seeds ?? block.seeds) {
    const instances = block.families.map((family) => generateFamily(family, seed));
    const dataset = aggregateFamilies(seed, instances);
    const oracle = labelAll(dataset.observations, oracleContext(dataset.observations));
    const rows = documentedRows(dataset.observations, oracle, dataset.recon_report, SEARCH_BOUND);
    const reportPath = input.writeReconReport(seed, input.encodeJsonl(dataset.recon_report));
    const agentInput: AgentInput = Object.freeze({
      observations: dataset.observations,
      config: Object.freeze({ llm_mode: "offline", strict_replay: false, split: "test", seed }),
    });

    const runs = new Map<BenchV2Arm, ArmRun>();
    for (const arm of BENCH_V2_ARMS) {
      const result = await runArm(arm, agentInput, reportPath);
      runs.set(arm, result);
      probes[arm] += result.run.probes_spent;
    }
    const assay = runs.get("ASSAY");
    /* c8 ignore next */
    if (assay === undefined) throw new Error("bench-v2: the ASSAY reference arm did not run");

    for (const instance of instances) {
      const targets = targetsOf(instance);
      const familyRows: DocumentedTargetRow[] = rows.filter((r) => targets.has(r.target_id));
      units.push({
        block: block.block,
        seed,
        family: instance.family_id,
        records: instance.observations.length,
        documented_counts: documentedCounts(familyRows),
      });
      const shared = {
        family: instance.family_id,
        rows: familyRows,
        true_target_of_entity: new Map(instance.ground_truth.allocations.map((a) => [a.entity_id, a.settlement_id])),
        entity_amount_paise: entityAmountsPaise(instance.observations),
        detached_entity_ids: detachedEntityIds(instance.observations),
        settlement_value_paise: settlementValuePaise(instance.observations),
      };
      const reference = new Set(scoped(assay.run, targets).abstentions.map((a) => a.source_entity_id));
      for (const [arm, result] of runs) {
        const run = scoped(result.run, targets);
        armUnits.get(arm)?.push({
          ...shared,
          run,
          certificate_reason_of_target: new Map([...result.reasons].filter(([t]) => targets.has(t))),
          ...(arm === "ASSAY" ? {} : { reference_abstentions: reference }),
        });
      }
    }
  }

  const headline: BenchV2HeadlineRow[] = [];
  const byFamily: BenchV2HeadlineRow[] = [];
  for (const arm of BENCH_V2_ARMS) {
    const armSet = armUnits.get(arm) ?? [];
    headline.push({ block: block.block, agent: arm, ...benchV2Metrics(armSet, "OVERALL") });
    for (const report of benchV2ByFamily(armSet)) byFamily.push({ block: block.block, agent: arm, ...report });
  }
  return { units, headline, by_family: byFamily, probes_spent: probes };
}

/** The report `scripts/seal-bench-v2.mjs` reads, over every block scored. */
export function benchV2Report(scores: readonly BenchV2BlockScore[]): Record<string, unknown> {
  return {
    benchmark: "bench-v2",
    llm_mode: "offline",
    arms: BENCH_V2_ARMS,
    units: scores.flatMap((s) => s.units),
    headline: scores.flatMap((s) => s.headline),
    by_family: scores.flatMap((s) => s.by_family),
    probes_spent: scores.map((s, i) => ({ block: s.units[0]?.block ?? String(i), ...s.probes_spent })),
  };
}
