# BENCH_V2_SEAL_ORDER — how bench-v2 is scored and sealed

**Status:** written 2026-12-23, **before any bench-v2 corpus exists**. It
closes the eight open items `docs/BENCH_V2_PREREGISTRATION.md §8` left to the
seal order. It changes nothing that document fixes: the pre-registration is
untouched (gate G-D), and so are its corpus, predicates, metrics, predictions
and gates.

## The run, in order

1. `pnpm run bench-v2:score --corpus` scores blocks P and S once and writes
   `runs/bench-v2/report.json`. It refuses to run if that file already exists,
   and it runs only with the explicit flag. Once a corpus exists, `§9` allows
   no amendment.
2. `node scripts/seal-bench-v2.mjs --report runs/bench-v2/report.json --prereg-commit a0448de`
   evaluates gates G-A to G-F and writes `runs/bench-v2-seal/seal.json` only
   if all six pass. Add `--check` to evaluate the gates without writing.
3. The push time of the pre-registration commit is read from
   `gh api repos/UditSinghChauhan/razorpay-finance-controller/activity` and
   recorded in the results document beside the table (`§1` header).

4. `pnpm run bench-v2:score --verify` re-scores the corpus and fails unless it
   reproduces `runs/bench-v2/report.json` byte for byte. It writes nothing, so
   anyone can check the sealed numbers without being able to replace them.

A dry run at test seeds, `pnpm run bench-v2:score --seeds 7001-7002 --out <path>`,
exercises the whole path. The seal refuses its report on G-F by design, because
those seeds informed the predictions.

## The eight open items, closed

1. **Rates.** Convention 1, as `§2.1` decided. Unchanged.
2. **Seeds.** `BENCH_V2_BLOCKS` in `packages/generator/src/seeds.ts` declares
   block P (17 seeds) and block S (5 seeds) as `§2.2` names them, outside
   `§6.1`'s split table. `packages/generator/tests/seeds.test.ts` checks that no
   corpus seed is a `§6.1` seed or lies in any range of the test-seed registry.
   That is the same check as G-F, made before the run.
3. **The recon-report read for the documented model.** None is needed. The
   scorer generates each seed and scores it in one process, so the documented
   model takes the generator's rows as a value. No file is read, and no guard
   zone changes. No agent sees those rows: `ASSAY-PROBE` reaches them only
   through `reconReportExecutor`, over the file the scorer writes for it, in
   the existing `PROBE_DISPATCH` zone (M63).
4. **Certificate reasons** are read off each arm's own `RunEvidence` in
   `apps/cli/src/bench-v2/score.ts`. `AgentRun` is not widened.
5. **M-D's pairing.** On the same dataset, `ASSAY`'s abstentions are passed to
   every other arm as `reference_abstentions`. That includes `A2-NOABSTAIN`,
   whose M-D is the headline. `entityAmountsPaise`, `detachedEntityIds` and
   `settlementValuePaise` are taken over the family's own observations.
6. **The report shape** is `benchV2Report`: the `units` and `headline` the
   seal script reads, plus `by_family` for the results table and
   `probes_spent` per arm and block.
7. **`SPEC_VERSION`** stays 1.4.39. No engine byte moved.
8. **The scoring path.** `apps/cli/src/bench-v2/score.ts`, run by its own
   bin, `apps/cli/bin/assay-bench-v2.mjs`, so T0-11's eight commands stay as
   they are. It stays out of `apps/api`, which may name no benchmark artifact.
   - Each seed is **one dataset**: the block's families aggregated, giving the
     13,135 and 10,502 records `§2.2` states.
   - Every arm runs once over that dataset, offline (`§1.1`).
   - Each `(seed, family)` is **one unit**. An arm's run is restricted to the
     settlements and bank lines that family's instance owns, so an abstention
     is counted once, in its own family. The figures are "tallied per dataset
     and summed, never pooled by target id" (`§4`). A test checks that the
     families sum to OVERALL for every arm and metric.

## Arms

The six `§5` arms, all `--llm=offline`: `ASSAY`, `A1-NOVALIDATE`,
`A2-NOABSTAIN`, `A3-NOLLM`, `B0-IDONLY` and `ASSAY-PROBE`. `B2-LLM-DIRECT` is
not scored (`§5`).

**No language-model arm is added.** The project plan once proposed one: Gemini
choosing which settlement to probe, beside a random-probe and an oracle-probe
arm. It is not added, for two reasons:

- Adding it would amend a pre-registration that was pushed on 2026-11-25. That
  is allowed before any corpus exists, but it costs the strongest evidence of
  order this benchmark has.
- On this corpus the probe choice cannot move a result. Every probed component
  holds two settlements under a budget of three (`§5.2`), so any policy that
  probes at all ends up probing both. A model arm would therefore read the same
  as `R3`'s deterministic policy.

What a model contributes to ASSAY is explanation, and that is outside what
bench-v2 measures (`§6`, "What is not claimed").

## What a dry run at test seeds 7001-7002 showed

Recorded so that the path's behaviour is on file before the corpus exists.
These are not results.

- Block P, per seed: T 15, D 3, I 6, S 12, X 0.
  - `ASSAY`: M-A 1.0, M-B 1.0, M-C 0.833, M-G 0.0.
  - `ASSAY-PROBE`: M-B 0.0, with 18 probes per seed.
- Block S, per seed: T 6, I 6, S 12, X 3.
- `A1-NOVALIDATE` and `A3-NOLLM` equal `ASSAY` on every line.
- Runtime is about 21 s per block-P seed and 14 s per block-S seed on the
  build container, so the corpus takes about 7 minutes.
- `scripts/seal-bench-v2.mjs --check` on that report passed G-A to G-E and
  refused only on G-F, the test seeds.
