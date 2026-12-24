# Limitations

What ASSAY does not show, and where its own measurements fell short. Each line
points to the evidence.

## Where the sealed benchmark missed

- **The probe budget is sized for two-settlement components.** `P_MAX = 3`
  covers every component the pre-registration modelled, but in 2 of 17 block P
  seeds a component was larger, the budget ran out and one discriminable
  target per seed stayed unresolved (M-B 2 / 51, not 0). ASSAY held those
  targets back instead of guessing, but the predicted result did not hold.
  [`docs/BENCH_V2_RESULTS.md` §2](docs/BENCH_V2_RESULTS.md)
- **Sub-τ commits can be wrong.** On immaterially ambiguous targets (`A03`,
  gross delta ₹51–₹80) the engine commits one twin by design, and 22 of those
  commits in block P went to the wrong settlement. The amounts are below the
  materiality threshold, but a reviewer reading "no wrong allocation" should
  know they exist. The pre-registered falsifier counts them, so it fires.
- **Block S is not a valid measurement.** Its populations differ from the
  pre-registered counts on all five seeds, and the seal gates did not enforce
  the exact counts the pre-registration promised. Only block P carries the
  claim.
- **The frozen engine abstains on targets that evidence could settle.**
  Without a probe, ASSAY abstains on all 51 discriminable targets (M-B 1.000).
  This was predicted and published, not fixed.

## What the data can't show

- **All benchmark data is synthetic.** Settlements, bank lines and the recon
  report are generated from a known true state. Nothing here is measured on a
  real merchant's books.
- **Razorpay test mode is read-only and small.** The client reads test-mode
  orders, payments and refunds (5 orders, 5 payments, 2 refunds in the
  recorded snapshot). Settlements and bank lines stay synthetic, because test
  mode doesn't produce real ones.
- **The recon report the probe reads is written by the generator** from the
  true state, so `ASSAY-PROBE` measures whether the pipeline uses evidence
  correctly, not how good real evidence is.

## What the model does and doesn't do

- **No result depends on a language model.** Every benchmark arm runs offline,
  and probe selection (`R3`) is a deterministic policy there. In the app,
  Gemini may choose probes and write explanations, and changes no result
  against the offline run.
- **No model arm was benchmarked.** With at most two settlements per modelled
  component and a budget of three probes, any probing policy probes both, so
  a model can't score differently on this corpus. This says nothing about a
  model's probe selection on harder data.

## Open failure modes

- Components larger than `P_MAX` settlements, as above.
- Search-bound pools that absorb neighbouring targets on the same day, which
  is the likely cause of block S's counts (not traced).
- Anything outside the generator's families is unmeasured.
