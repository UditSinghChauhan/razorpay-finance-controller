# BENCH_V2_RESULTS — the sealed bench-v2 corpus

**Status:** scored once on 2026-12-23 and sealed. Nothing here was re-run to
pass, and nothing in the engine, corpus, documented model or pre-registration
was changed after the run.

## §1 Order of events

| | |
|---|---|
| Pre-registration | `docs/BENCH_V2_PREREGISTRATION.md` at commit `a0448de`, sha256 `439f556f…6363` |
| Pre-registration pushed | **2026-11-24T19:52:26Z** (GitHub activity API: `branch_creation` of `feat/bench-v2-measurement` at `a0448de`). The earlier version `63b4344` was never pushed. |
| Scoring path merged | `e98a4fd` (PR 9), dry run at test seeds 7001–7002 only |
| Corpus scored | 2026-12-23, `pnpm run bench-v2:score --corpus`, every arm `--llm=offline`, 6 min |
| Report | `runs/bench-v2/report.json`, sha256 `76daeda7…18f0` |
| Seal | `runs/bench-v2-seal/seal.json`: gates G-A to G-F all pass |
| Reproduction | `pnpm run bench-v2:score --verify` re-scores the corpus and checks it reproduces the report byte for byte |

## §2 Verdict

**By the letter of §6, bench-v2 does not support its full claim.** Two things
fail, and both are reported as measured:

1. **Criterion 1 fails for `ASSAY-PROBE`: M-B is 2 / 51, not 0.0.** In seeds
   9208 and 9215 the policy stopped with `PROBE_BUDGET_EXHAUSTED` before it
   reached one `A04` `S₂` each, so those two targets abstained. It spent 17
   probes in each of those seeds, not 18. The pre-registration assumed every
   `A04` component holds two settlements; the probe count suggests that in
   these two seeds two `A04` instances share one component, which `P_MAX = 3`
   cannot cover (inferred from the count, not traced). The failure is in the
   safe direction: the arm held the targets back and committed nothing wrong
   on them.
2. **The first falsifier fires as written: `ASSAY-PROBE` commits wrong
   allocations on `A03`** (22 across block P, 0–3 per seed). This was counted
   after the seal with the same deterministic pipeline, because the report
   tallies wrong allocations only on `T`. Plain `ASSAY`, which dispatches no
   probe, commits the identical 22 on the same seeds. They are `AMB-3`
   targets, whose sub-τ commit the pre-registration itself predicts
   (`IMMATERIALLY_AMBIGUOUS`, "commits"), so the probe caused none of them. The
   falsifier says "on any family", though, so it is reported as firing and not
   argued away.

What holds:

- **`ASSAY` meets its profile exactly as predicted**: it abstains on all 255
  documented truly ambiguous targets (M-A 1.000), on none of the 204 single
  allocation targets (M-G 0.000), and on all 51 discriminable targets (M-B
  1.000, predicted poor and not a criterion).
- **Every `A04` `S₂` that `ASSAY-PROBE` commits (49 / 49) is the true twin**,
  no `A04` `S₁` and no `AMB-1`/`AMB-2` target commits, and no component spends
  more than `P_MAX`.
- `A1-NOVALIDATE` and `A3-NOLLM` equal `ASSAY` on every line, and the forced
  choice arm `A2-NOABSTAIN` misallocates at a coin's rate (0.522, inside its
  band), which is what abstention is protecting against.
- No `MATERIALITY_UNDETERMINED` in any arm, and block P's populations match
  §2.4 exactly on all 17 seeds.

**Block S is invalid by §2.4's own rule.** All five seeds differ from the
expected counts: `T` 24 not 30, `S` 53 not 60, `X` 32 not 15. Some `A01`,
`A03` and `B01` targets are labelled `SEARCH_BOUND_ORACLE`, most likely because
they share days with `A05`'s search-bound pools (not traced). §2.4 calls this a
generator defect and says the seal refuses it, but the coded gates G-A to G-C
check only that each population is non-empty, so the seal passed. That gap
between the document and the gates is reported here; block S is not part of
the §6 criterion, and its numbers below are shown for completeness only.

## §3 Block P: predictions against measurements

17 seeds (9200–9216), 85 units. Values are numerator / denominator.

### `ASSAY` (and `A1-NOVALIDATE`, `A3-NOLLM`, identical on every line)

| Metric | Predicted | Tolerance | Measured | |
|---|---|---|---|---|
| M-A abstention recall | 1.000 | ≥ 0.95 | 255 / 255 = 1.000 | pass |
| M-B false abstention | 1.000 (expected poor) | — | 51 / 51 = 1.000 | as predicted |
| M-C abstention precision | 0.833 | [0.80, 0.86] | 255 / 306 = 0.833 | pass |
| M-E mean gap | ≈ 670 bps | [560, 780] | 204,430 / 306 = 668 bps | pass |
| M-F reason mix | `EVIDENCE_TIE` 306 / 306 | exact | `EVIDENCE_TIE` 306 / 306 | pass |
| M-G spurious abstention | 0.000 | ≤ 0.05 | 0 / 204 = 0.000 | pass |

### `A2-NOABSTAIN` (M-D, forced choice on `T ∩ A_ASSAY`)

| Metric | Predicted | Tolerance | Measured | |
|---|---|---|---|---|
| rate | 0.50 | [0.41, 0.59] | 71 / 136 = 0.522 (119 excepted, no allocation) | pass |
| share | 0.50 | [0.25, 0.75] | 0.696 | inside |
| value, paise (prediction is the Monte-Carlo median) | 265,625,607 | [140,691,034, 605,424,067] | 548,143,050 | inside |

The corpus's total settlement value is ₹776,955,732.79; the contested value
`A2` had to assign an owner for is ₹7,874,326.39.

### `ASSAY-PROBE`

| Metric | Predicted | Tolerance | Measured | |
|---|---|---|---|---|
| M-B | 0.000 (0 / 51) | exact | **2 / 51 = 0.039** | **miss** |
| `S₂` commits true | 51 / 51 | exact | 49 / 49 committed, all true; 2 abstained | miss (count) |
| probes spent | 306 | exact | **304** | **miss** |
| per-component attempts | ≤ 3; 2 on every twin component | exact | ≤ 3 everywhere; budget exhausted on one component in 2 seeds | miss (the "2 each") |
| `A04` `S₁` abstains | 51 / 51 | exact | 51 / 51 | pass |
| M-A | 1.000 | ≥ 0.95 | 255 / 255 = 1.000 | pass |
| M-C | 1.000 | ≥ 0.95 | 255 / 257 = 0.992 | pass |
| M-E | ≈ 405 bps | [330, 480] | 106,656 / 257 = 415 bps | pass |
| M-F | `NO_USEFUL_PROBE_AVAILABLE` 255 / 255 | exact | `NO_USEFUL_PROBE_AVAILABLE` 251, `PROBE_BUDGET_EXHAUSTED` 6 | **miss** |
| M-G | 0.000 | ≤ 0.05 | 0 / 204 = 0.000 | pass |
| wrong allocations | none, any family | falsifier | 0 on `T` and `D`; 22 on `A03` (same as `ASSAY`) | **fires** |

### `B0-IDONLY`

Commits on nothing it can't match by id: M-A 0 / 255, M-B 0 / 51, M-G 0 / 204.

## §4 Block S (invalid populations, shown for completeness)

5 seeds (9300–9304), 20 units.

| | Predicted | Measured |
|---|---|---|
| populations | `T` 30, `D` 0, `S` 60, `X` 15 | `T` 24, `D` 0, `S` 53, `X` 32 |
| `ASSAY` M-A | 1.000 | 24 / 24 (32 excluded) |
| `ASSAY` M-C | 1.000 | 24 / 24 |
| `ASSAY` M-E | ≈ 390 bps [320, 470] | 8,967 / 24 = 374 bps |
| `ASSAY` M-F | `EVIDENCE_TIE` 30, `SEARCH_BOUND_EXCEEDED` 15 | `EVIDENCE_TIE` 26, `SEARCH_BOUND_EXCEEDED` 30 |
| `ASSAY` M-G | 0.000 | 0 / 53 |
| `A2` M-D rate / share / value | 0.50 / 0.50 / 34,537,671 | 6 / 12 = 0.50 / 0.349 / 30,693,446 |
| `ASSAY-PROBE` probes | 30 | 26 |

## §5 Seal gates

| Gate | Checks | Result |
|---|---|---|
| G-A, G-B | documented `T` and `D` populations non-empty | pass (`TA` 279, `D` 51) |
| G-C | headline denominators non-empty | pass |
| G-D | pre-registration byte-identical to `a0448de`, on a remote branch | pass |
| G-E | `runs/seal-v1.0.13`, `bench/test`, `bench/dev` untouched | pass |
| G-F | no corpus seed in a test-seed range | pass |

## §6 What this means

The engine's abstention does what it was built to do on block P: it holds
back every target the documented model calls truly ambiguous and nothing it
calls single. Dispatching a probe resolves 49 of the 51 targets the documented
model says evidence can discriminate, always to the right owner, and the two
it could not reach it held back rather than guessed. The two pre-registered
claims that did not hold, a probe budget sized for two-settlement components
and a falsifier that counts sub-τ commits, are now known facts about the
design, and they are listed in `LIMITATIONS.md` instead of being tuned away.
