import { BENCH_V2_BLOCKS } from "@assay/generator";

import { encodeJsonl } from "../artifacts/jsonl.js";
import { diskSink, dirname, exists, join, resolve } from "../fs/io.js";
import { benchV2Report, scoreBenchV2Block, type BenchV2BlockScore } from "./score.js";

/**
 * `pnpm run bench-v2:score` (`bin/assay-bench-v2.mjs`): bench-v2's scoring run, offline, no key.
 *
 *   --seeds <from>-<to> --out <path>   a dry run at test seeds; the seal refuses its report (G-F)
 *   --corpus                            the pre-registered corpus, once: writes runs/bench-v2/report.json
 *                                       and refuses if that file already exists
 *
 * The corpus run is the one step that cannot be repeated: once a corpus exists,
 * `docs/BENCH_V2_PREREGISTRATION.md §9` allows no amendment. Nothing runs it
 * without the explicit flag.
 */

export const CORPUS_REPORT = "runs/bench-v2/report.json";

export interface BenchV2ScoreContext {
  readonly argv: readonly string[];
  readonly out: (line: string) => void;
  /** The repository root, where `runs/bench-v2/` lives. */
  readonly root: string;
}

function flagOf(argv: readonly string[], name: string): string | true | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const next = argv[i + 1];
  return next === undefined || next.startsWith("--") ? true : next;
}

function parseSeeds(raw: string): readonly number[] {
  const m = /^(\d+)-(\d+)$/.exec(raw) ?? /^(\d+)$/.exec(raw);
  if (m === null) throw new Error(`--seeds takes <from>-<to>, got ${raw}`);
  const from = Number(m[1]);
  const to = Number(m[2] ?? m[1]);
  if (to < from) throw new Error(`--seeds ${raw} is empty`);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

const fmt = (m: { numerator: number; denominator: number; excluded: number }): string =>
  `${String(m.numerator)}/${String(m.denominator)}${m.excluded > 0 ? ` (${String(m.excluded)} excl.)` : ""}`;

function summary(score: BenchV2BlockScore, out: (line: string) => void): void {
  for (const row of score.headline) {
    const cells = row.metrics.map((m) => `${m.id} ${fmt(m)}`).join("  ");
    out(`  block ${row.block}  ${row.agent.padEnd(13)} ${cells}  probes ${String(score.probes_spent[row.agent])}`);
  }
}

/** Runs the scoring; returns the exit code. */
export async function benchV2Score({ argv, out, root }: BenchV2ScoreContext): Promise<number> {
  try {
    await score(argv, out, root);
    return 0;
  } catch (error) {
    out(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function score(argv: readonly string[], out: (line: string) => void, root: string): Promise<void> {
  const sink = diskSink();
  const corpus = flagOf(argv, "corpus") === true;
  const seedsFlag = flagOf(argv, "seeds");
  const outFlag = flagOf(argv, "out");
  if (corpus === (seedsFlag !== undefined)) {
    throw new Error("usage: pnpm run bench-v2:score --seeds <from>-<to> --out <path>  |  pnpm run bench-v2:score --corpus");
  }
  const reportPath = corpus ? join(root, CORPUS_REPORT) : typeof outFlag === "string" ? resolve(outFlag) : null;
  if (reportPath === null) throw new Error("a dry run needs --out <path>");
  if (corpus && exists({ path: reportPath, zone: "SEAL" })) {
    throw new Error(`${CORPUS_REPORT} already exists: the corpus is scored once and never overwritten`);
  }
  const seeds = typeof seedsFlag === "string" ? parseSeeds(seedsFlag) : undefined;

  // Each seed's recon report, for ASSAY-PROBE's executor; regenerable, so under tmp/ (ignored).
  const work = join(dirname(reportPath), "tmp");
  const scores: BenchV2BlockScore[] = [];
  for (const block of BENCH_V2_BLOCKS) {
    const started = Date.now();
    const blockScore = await scoreBenchV2Block({
      block,
      ...(seeds === undefined ? {} : { seeds }),
      encodeJsonl,
      writeReconReport: (seed, jsonl) => {
        const path = join(work, `recon_report_${block.block}_${String(seed)}.jsonl`);
        sink.write(path, jsonl);
        return path;
      },
    });
    out(`block ${block.block}: ${String(blockScore.units.length)} units in ${String(Math.round((Date.now() - started) / 1000))} s`);
    summary(blockScore, out);
    scores.push(blockScore);
  }
  if (corpus && exists({ path: reportPath, zone: "SEAL" })) throw new Error(`${CORPUS_REPORT} appeared during the run`);
  sink.write(reportPath, `${JSON.stringify(benchV2Report(scores), null, 2)}\n`);
  out(`report: ${reportPath}`);
}
