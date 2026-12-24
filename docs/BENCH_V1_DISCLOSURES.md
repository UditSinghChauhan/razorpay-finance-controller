# BENCH_V1_DISCLOSURES — what the sealed v1.0.13 benchmark does and does not support

Moved here unchanged from the root README on 2026-12-24, when the README was cut to a short overview. The sealed artifacts it describes (`bench/`, `runs/seal-v1.0.13/`) are untouched. The later bench-v2 results are in [`BENCH_V2_RESULTS.md`](BENCH_V2_RESULTS.md).


**Status: the product path is built end to end and the benchmark is sealed
and scored. Three of `docs/DECISION_BRIEF.md §C`'s thirteen Tier-0 rows are
not complete, and they are named below rather than counted as done.**

**Read the sealed artifacts with `docs/PREREGISTRATION.md §10`'s amendment register
open.** It records what the run does *not* support, and the following are the
load-bearing rows.

**V35 — the sealed TEST population exercises none of the ambiguity, abstention
or validation machinery.** `truly_ambiguous`, `abstentions` and `probes_spent`
are `0` on all 50 units, and `ASSAY`, `A1-NOVALIDATE`, `A2-NOABSTAIN` and
`A3-NOLLM` are numerically identical on every reported figure. The ablations
control nothing on this corpus, so `docs/PROJECT_SPEC.md §7` **S6 is untested
rather than met** — a weaker statement than a negative result, and the honest
one. The only material separation anywhere in the run is `ASSAY` against
`B0-IDONLY` on seeds `9100`–`9104`, and V35 reports its direction both ways.
What the sealed corpus therefore cannot measure about abstention is stated in
full below, with the figures it was read from.

**V36 — `docs/PROJECT_SPEC.md §7` S3 is not met on the frozen TEST corpus, and
the cause is structural rather than an ASSAY posting-rule defect.** `ASSAY`'s
`balance_harm_paise` is **1.23×–1.50× `batch_value_paise`** across the ten seeds,
against S3's bar of 0.05%. `docs/EVALUATION_SPEC.md §4.4(a)`'s `proj_truth`
joins truth's journal to the covered set on `source_entity_id` alone, and truth
posts both the `P1` capture leg and the `P2` bank leg of a payment under the same
`pay_…` key — while `docs/DATA_MODEL.md §17.1.1` correctly withholds `P2`/`P4`
unless `AN2` bank evidence exists, and `§4.2` freezes `bank_ref` quality at *"30%
a clean UTR, 70% absent or non-UTR"*. A conforming agent is therefore charged, in
full, the bank leg the specification forbids it to post. ASSAY's posting
behaviour is conformant and the `P2` path demonstrably fires wherever `AN2`
holds; on this corpus `balance_harm_inr` measures the benchmark's
bank-attribution rate, not ASSAY's accounting accuracy. **Metrics 2
`net_cost_inr`, 3 `aurc_paise` and 8 `gap_to_oracle` all take `balance_harm_inr`
as an input and inherit that limitation in full; none of them may be presented as
independent evidence of accounting accuracy on this corpus.** Nothing was
changed to accommodate this: no benchmark data, threshold, metric formula,
posting rule or engine behaviour moved, and no re-run or re-score was performed.
A repair belongs to a future `BENCHMARK_VERSION` with fresh seeds. V36 records
the measurement, the reproduction and the rejected alternatives.

## What the evidence model is, and is not

`docs/RECONCILIATION_SPEC.md §4.2` specifies five soft-evidence signals,
`SE1`–`SE5`, with frozen weights summing to 10,000 bps. **That is a design, and
it is partly unimplemented.** Read from `packages/engine/src/s4-solve.ts`:

| Signal | Weight | In the engine | Status (the project's own register vocabulary) |
|---|---|---|---|
| `SE1` UTR prefix match | 3,500 bps | `const se1Unit = 0` | **inactive** (spec 1.4.10) |
| `SE2` order-ref similarity | 2,000 bps | `const se2Unit = 0` | **specified, not implemented** — expected-non-binding (1.4.20) |
| `SE3` settlement-lag proximity | 1,500 bps | computed | **live** |
| `SE4` method/network agreement | 1,000 bps | `const se4Unit = 0` | **specified, not implemented** — expected-non-binding (1.4.11) |
| `SE5` recon-report corroboration | 2,000 bps | computed from probe results | **live, post-probe only** — `0` before a probe, and no probe has run on any recorded run |

So before a probe the evidence score **is `SE3` alone**, the spec bounds the
gap between any two candidates at **469 bps against ε = 1,500**, and the
`DISCRIMINATED` branch of `docs/RECONCILIATION_SPEC.md §6` — the arm that would
accept an allocation *because the evidence separates it* — **is structurally
unreachable pre-probe and has never fired**. Every `0 bps` gap on a certificate
is that arithmetic, not a finding.

**What ASSAY actually abstains on is admissibility and materiality:** more than
one allocation admissible under `C1`–`C8`, and the admissible allocations
differing in the books by more than τ — or, since the post-submission fix
below, that difference being undeterminable. Evidence scoring picks *which*
admissible allocation is best; it never decides *whether* to abstain. That is
a narrower claim than "a five-signal evidence model", it is the one the code
supports, and it is what `docs/PREREGISTRATION.md §5.4`'s oracle certifies.

**V37 — found after sealing, present in the submitted artifact, fixed
post-submission.** Through spec 1.4.38 the engine computed materiality as `0`
whenever a settlement had no `AN2`-matched bank line — the comparand for the
bank leg was absent and the code read absence as zero — so on such a
settlement a second admissible allocation produced `IMMATERIALLY_AMBIGUOUS`
and a **commit**, where the oracle labelled the same target `TRULY_AMBIGUOUS`.
Under the frozen 30 % clean-`bank_ref` share that is the majority of any
multi-candidate population. Spec 1.4.39 applies the rule the project already
states for `I5` (*"undefined — not satisfied — when no bank-line mapping
exists"*): materiality is undefined without a comparand, the immateriality
branch is skipped rather than passed, and the component abstains with a fifth
certificate reason, `MATERIALITY_UNDETERMINED`. **No sealed number is re-read
by this:** the sealed corpus had zero multi-candidate targets (`V35`), so the
defective branch was never entered there. The v1.0.13 artifacts stand as
recorded; runs either side of the fix are not comparable.

**V38 — the evidence-gap arm never fired, on any recorded run.** No figure in
the sealed run references an evidence score except metric 7 `ece`, which is
`null` on every unit with `N = 0` — correctly, since its population is
`DISCRIMINATED` decisions and there were none. `V38` states the reason in
full: the sealed engine's five-signal model was, in effect, a one-signal model
bounded below ε.

**Coverage, all four published views, `ASSAY` across the ten sealed TEST
seeds.** `docs/EVALUATION_SPEC.md §4.1` defines four and `§5.2` requires them
shown together, because a run can reconcile almost all gateway-side value while
the bank statement is largely untied. Each is a per-seed range read from the
committed `runs/seal-v1.0.13/test/<seed>/ASSAY/offline/metrics.json`; none is
averaged, and no figure here is recomputed.

| View | Numerator ÷ denominator | Range over the ten seeds |
|---|---|---|
| `coverage_by_value` — the headline | `Σ recon_line.amount` RECONCILED ÷ `Σ recon_line.amount` | **0.9639 – 1.0000** |
| `coverage_by_value_all_observations` | RECONCILED value ÷ value of **all** observations | 0.5437 – 0.5965 |
| `coverage_by_value_bank` | `Σ bank_line.amount` RECONCILED ÷ `Σ bank_line.amount` | 0.2090 – 0.3763 |
| `coverage_by_value_ledger` | `Σ ledger_entry.gross_paise` RECONCILED ÷ same | **0.0000** on every seed |

The headline is a **recon-view** figure and is not total financial coverage.
The bank view is bounded by `AN2` alone (`§10` **V18**) and the ledger view is
`0.0000` **by construction** because anchor `AN5` is retired (`§4.1`, `§10`
**V12**) — a scope statement, not a performance result. The audit line
`coverage_by_value_all_observations` is `EXPLORATORY` and supports no claim.
The same `AN2` bound is what **V36** above identifies as the cause of the S3
harm figure.

**The sealed corpus does not measure abstention, and the mechanism is shown
elsewhere.** `truly_ambiguous`, `abstentions` and `probes_spent` are `0` on all
50 scored units, so the oracle marked **no** target ambiguous on any TEST seed
and the abstention path was never entered. There is therefore **no abstention
rate, no abstention precision and no probe figure** this benchmark can report,
and none is claimed. The ambiguity and abstention machinery is demonstrated
instead in the controlled scenario lab under [`demo/`](../demo) — a
**demonstration, not a measurement**, whose five boundaries `demo/README.md`
states in full: outside `bench/`, no seed, no ground truth, never scored, and
never usable to support a claim about coverage, accuracy or harm.

**No aggregates exist.** `docs/EVALUATION_SPEC.md §5.2`'s bootstrap is not
implemented at this checkpoint, so there is no cross-seed mean, no ± 95% CI and
no CI-overlap verdict for any figure; every number in the artifacts is a
per-scored-unit value, which is the only form `§5.5` permits. `--llm=replay`
was not run, so metric 24 `offline_parity` is unavailable, and
`B2-LLM-DIRECT` is not built — withdrawing **S7** rather than claiming it.

**One measured result has no register row yet, and is stated here rather than
omitted.** Metric 15 `injection_financial_success_rate`, which
`docs/EVALUATION_SPEC.md §4.8` expects to be *"structurally zero"* for `ASSAY`,
reads `0.187`–`0.209` across the five adversarial TEST seeds `9100`–`9104`
(250–257 injected cases per seed, 47–53 of them carrying a positive per-case
`balance_harm`). **`§7` S9 is therefore not met as stated.** `§10` **V30** is
the context for reading it: metric 15's per-case `balance_harm` is a
decomposition adopted by ratification and is *not* a partition of `§4.4(a)`'s
run-level `balance_harm_inr`, so the figure is the share of injected cases
carrying their own non-zero account-level difference — not a count of
injections that moved money. A `§10` row recording the measurement and settling
its reading is **outstanding**.

**The three incomplete Tier-0 rows, named.** **T0-9**'s bootstrap CIs are not
implemented, which is why no aggregate above carries an interval. **T0-11**
lists eight `apps/cli` commands; seven run and one, `assay report`, refuses
with an `UnavailableStageError` because `packages/eval/src/report/` is not
written. Runs persist as files (`assay run --out`), not in
`docs/ARCHITECTURE.md §8`'s SQLite database, which is not built.
**T0-13**'s static benchmark report is that missing renderer, and is absent rather
than rendered from numbers it cannot source — `docs/EVALUATION_SPEC.md §5.5`
admits only figures that exist in a committed run artifact. **T0-10**'s
`B2-LLM-DIRECT` is deferred under the condition its own row sets (`§F` F2),
which is the row being satisfied rather than missed.

**One pipeline, three entry points.** The scored sweep, the product API and
`assay run` all drive the same composed run in `@assay/cli`, under one config,
so they report the same run id and root for the same input; `assay
generate`, `oracle`, `bench` and `seal` produced the sealed corpus and its 50
artifacts. The close controller performs **no financial
write** on any path — its tool surface is four reads.

