# ASSAY

[![verify](https://github.com/UditSinghChauhan/razorpay-finance-controller/actions/workflows/verify.yml/badge.svg)](https://github.com/UditSinghChauhan/razorpay-finance-controller/actions/workflows/verify.yml)

**A settlement-reconciliation controller for Razorpay payment data that refuses
to guess.** When the evidence admits more than one allocation of a settlement,
and the books would differ materially between them, ASSAY abstains with a
machine-checkable certificate and hands the case to a person.

**Live demo: [assay-blond.vercel.app](https://assay-blond.vercel.app/)**. It plays back answers
recorded from the real engine, so it needs no server, key or sign-in.

![Run, controller outcome, investigation queue, ambiguity certificate and ledger verification on the demo-500 period](docs/assets/demo.gif)

## What it does

- Reads three views of the same money: the gateway's settlement recon report,
  the bank statement and the merchant's own ledger.
- Reconciles what the evidence determines, and books each decision into a
  hash-chained, double-entry shadow ledger that anyone can re-verify from
  genesis.
- Abstains when the evidence doesn't determine the answer, and ranks every
  abstention and exception by rupee value for a reviewer.

## Who decides what

| Component | May | May not |
|---|---|---|
| Reconciliation engine (`packages/engine`) | Decide an allocation; its validation step is the only gate that posts | — |
| Shadow ledger (`packages/ledger`) | Book, hash-chained and replayable | Accept money from anything but a validated decision |
| Close controller (`packages/controller`) | Read, plan and escalate within 64 steps | Write anything financial: its tools are four reads |
| Language model (`packages/llm`) | Pick the next evidence probe, and explain a sealed decision | Decide or book: every id it names must exist, and no number it writes is kept |
| Person | Resolve what the evidence couldn't | — |

The model can change which question is asked, never a reconciled result.
Every abstention and exception ends at a person by construction.
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) draws the boundaries in full.

## Results

**bench-v2**, pre-registered on Nov 24, 2026 (UTC), then scored once offline and
sealed on Dec 23 ([full results](docs/BENCH_V2_RESULTS.md)). Block P, 17 seeds:

| | Measured | Predicted |
|---|---|---|
| Truly ambiguous targets held back | 255 / 255 | ≥ 95% |
| Single-match targets wrongly held back | 0 / 204 | ≤ 5% |
| Abstentions that were truly ambiguous | 255 / 306 = 0.833 | 0.80 – 0.86 |
| Forced-choice arm misallocating ambiguous targets | 71 / 136 = 52% | 41 – 59% |
| Probe arm: discriminable targets resolved | 49 / 51, all to the true owner | 51 / 51 |

What missed, as sealed:

- **The probe arm held back 2 of 51** discriminable targets: in 2 seeds its
  3-probe budget ran out. It held them rather than guessed, but the prediction
  failed.
- **The falsifier "no wrong allocation, any family" fires**: 22 commits on
  immaterial (below-threshold) targets went to the wrong twin. Plain ASSAY
  makes the same 22, so probing caused none.
- **Block S is invalid**: its populations differ from the pre-registration on
  every seed.

The earlier **bench-v1.0.13** (sealed Sep 1, 2026) measured
`coverage_by_value` 0.9639–1.0000 per seed, but its corpus never posed an
ambiguous case ([disclosures](docs/BENCH_V1_DISCLOSURES.md)).
[`LIMITATIONS.md`](LIMITATIONS.md) lists what none of this shows: all
benchmark data is synthetic.

## Razorpay test mode

A read-only client fetches orders, payments and refunds from Razorpay's test
mode. Five test payments and two refunds are recorded in
[`fixtures/razorpay-test/`](fixtures/razorpay-test) without keys or personal
data, and the **Razorpay test mode** demo period settles them in three batches.
Test mode produces no settlements or bank lines, so those stay synthetic.

## Run it

Node ≥ 22 and pnpm ≥ 11:

    git clone https://github.com/UditSinghChauhan/razorpay-finance-controller.git
    cd razorpay-finance-controller
    pnpm install
    pnpm run dev    # API on 127.0.0.1:8787, web app on the port Vite prints

Or from the command line, with no server:

    pnpm assay run --dataset demo/demo-500 --out /tmp/assay-run
    pnpm assay verify --run /tmp/assay-run

Nothing above needs a key. Only the explanation panel calls a model, and only
when `.env` names one (`ASSAY_EXPLAIN_PROVIDER=gemini` with `GEMINI_API_KEY`;
see [`.env.example`](.env.example)). Keys stay in `.env`, which git ignores.

## Check it

    pnpm run verify                  # typecheck, lint, 4,248 tests (what CI runs)
    pnpm run verify:determinism      # two runs against a live API: same run id, same ledger root
    pnpm run bench-v2:score --verify # re-scores the sealed corpus, byte for byte
    pnpm run demo:build              # the hosted demo, rebuilt from the API

The run id and ledger root are functions of the input, not of a clock: every
machine gets `run_1aced16f…` for `demo-500`.

## Repository

| Path | What |
|---|---|
| `packages/` | `money`, `domain`, `ledger`, `engine`, `probe`, `oracle`, `generator`, `eval`, `llm`, `controller` |
| `apps/api` | Local-bind HTTP API over the engine |
| `apps/web` | The reviewer UI, also built as the static demo |
| `apps/cli` | `assay` command line and the benchmark scoring |
| `demo/` | The six demo periods, product fixtures that are never scored |
| `docs/` | Specification, starting at [`DECISION_BRIEF.md`](docs/DECISION_BRIEF.md) |

## Provenance

Built for the Razorpay AI Buildathon 2026, Track 04: AI Finance Controller.
The submission (Sep 5, 2026) is frozen at tag `assay-buildathon-submission-2026`
(commit `956575fc`); it wasn't selected, and no feedback was given. A later
history rewrite changed only commit trailers: `git diff
assay-buildathon-submission-2026 255709ac` prints nothing. Work since then is
additive and leaves the sealed benchmark untouched.

MIT licensed.
