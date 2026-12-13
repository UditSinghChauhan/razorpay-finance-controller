import type { ProbeResultDetail } from "@assay/domain";
import { solve, type SolveInput, type SolveResult } from "@assay/engine";
import type { CertificateReason, EvidenceId, LlmProviderId, ProbeId, RunId } from "@assay/ledger";
import {
  R3OutputSchema,
  R3_SYSTEM_PROMPT_ID,
  adjudicate,
  answeringProvider,
  type LlmCall,
  type LlmProvider,
  type R3AvailableProbe,
  type R3CertificateSummary,
  type R3Input,
  type R3Output,
} from "@assay/llm";
import {
  acceptResult,
  decide,
  initialState,
  offerR3Proposal,
  probeEventBody,
  type ObservationUniverse,
  type ProbeEventBody,
  type ProbeLoopState,
  type R3Proposal,
  type RejectionReason,
} from "@assay/probe";

import { isDispatchable, type ProbeExecutor } from "./surface.js";

/**
 * The `RECONCILIATION_SPEC.md §6.6` chain, composed.
 *
 * ```
 *   engine S4          -> AMBIGUOUS with budget left
 *   packages/llm  R3   -> a proposal, as a VALUE
 *   packages/probe     -> P_max · pre-call I6 · the only ValidatedProbeCall
 *   apps/cli           -> dispatch, PROBE_DISPATCH-zoned
 *   packages/domain    -> ProbeResultDetail
 *   packages/probe     -> acceptResult, then the PROBE event body
 *   engine S4          -> re-solve from accumulated evidence
 *   packages/ledger    -> append (the caller's; this module returns drafts)
 * ```
 *
 * **`ASSAY` and `A3-NOLLM` run this function.** `ARCHITECTURE.md §10` requires
 * *"ablations [to be] configuration flags rather than forked codebases, which is
 * what makes them valid controls"*, and `EVALUATION_SPEC.md §3.2` requires an
 * ablation to differ *"in exactly one respect"*. The respect is
 * {@link ProbeRunInput.provider} and nothing else: the available-probe context,
 * the budget, the validation, the dispatch, the re-solve and the event body are
 * one code path taken by both arms.
 *
 * **`ASSAY-PROBE` runs it too, and differs from `A3-NOLLM` in one respect:
 * {@link ProbeRunInput.executor}** (Work Order 3c, M63). With it bound, the
 * composition offers `R3` the component's settlement ids and a proposal can be
 * answered; without it the context is empty and nothing can be. Everything else
 * — provider, budget, validation, event body, re-solve — is the same path.
 *
 * **Attribution, stated as a property of the code.** The context this module
 * hands `R3` is built by {@link buildAvailableProbes} **before** the provider is
 * consulted, from the same `SolveInput` and the same `ObservationUniverse`, so
 * neither arm can see an id the other cannot. Nothing downstream of the proposal
 * varies by provider.
 *
 * **This module appends nothing and mints no `ValidatedProbeCall`.** It returns
 * `PROBE` event drafts for the caller to append; `packages/probe` remains the
 * sole constructor of a call, and this file cannot build one.
 */

/**
 * One dispatched probe, ready for `packages/ledger`'s `postProbeEvent` (M65).
 *
 * Produced **only** after a dispatch returned and `acceptResult` took the
 * answer: a decline, a rejection and a stop produce none, so an arm that
 * dispatches nothing puts nothing on the chain.
 */
export interface ProbeEventDraft {
  /** Minted by `packages/probe` from the call and its answer — the ledger's `ValidatedProbeEvent`. */
  readonly body: ProbeEventBody;
  /** The probe's id on the component's certificate (`probes_attempted`). */
  readonly probe_id: ProbeId;
  /**
   * `THREAT_MODEL.md §T7`: *"every probe logged with its proposer"*. Read off
   * the `§19` record of the call whose answer was accepted, so a fallback to
   * `offline` is recorded as `offline` rather than as the provider first asked.
   */
  readonly proposer: {
    readonly type: "llm";
    readonly llm_provider: LlmProviderId;
    readonly model_id: string;
    readonly prompt_hash: string | null;
    readonly llm_call_id: string | null;
  };
}

/** Why the loop stopped, when it stopped without a determined solve. */
export interface ProbeRunStop {
  readonly certificate_reason: CertificateReason;
  /** `null` when `R3` declined; the control that refused otherwise (`N1`). */
  readonly rejection: RejectionReason | null;
  readonly argument: string | null;
}

export interface ProbeRunResult {
  /** The last `S4` result — the one a decision is taken from. */
  readonly solve: SolveResult;
  readonly state: ProbeLoopState;
  readonly events: readonly ProbeEventDraft[];
  /** `DATA_MODEL.md §19` records every call, accepted or not. */
  readonly calls: readonly LlmCall[];
  /** `null` when `S4` reached a determined outcome and no abstention is forced. */
  readonly stop: ProbeRunStop | null;
}

/** The entity ids one component can offer as probe arguments. */
export interface AvailableProbeContext {
  readonly settlement_ids?: readonly string[];
  readonly payment_ids?: readonly string[];
  readonly order_ids?: readonly string[];
  readonly refund_ids?: readonly string[];
}

/**
 * `ARCHITECTURE.md §6`'s *"list of available probes"*, built once per iteration.
 *
 * Three filters, in this order, and each is somebody else's rule rather than
 * this module's:
 *
 * 1. **Pre-call `I6`** (`DECISION_BRIEF.md §L.1` rule 8) — an argument that names
 *    no observation is not eligible. `packages/probe` re-checks this
 *    *"independently of any allowlist check"* on whatever comes back; running it
 *    here as well is what `PREREGISTRATION.md §7`'s *"passing deterministic
 *    validity and pre-call `I6`"* means for the context.
 * 2. **A committed source** — a probe this build cannot dispatch is not offered,
 *    because proposing it could only burn `P_max` on a refusal. Today that is
 *    `fetch_settlement_recon` alone (spec 1.4.22, M36); see `surface.ts`.
 * 3. **Deduplicated and sorted** — so the context, and therefore `§19`'s
 *    `input_hash`, is a function of the component rather than of the caller's
 *    iteration order. Selection does **not** depend on it:
 *    `PREREGISTRATION.md §7` takes the lexicographically smallest, which is
 *    order-independent by construction.
 *
 * The order of {@link R3_CONTEXT_KINDS} is `RECONCILIATION_SPEC.md §6.2`'s
 * declaration order, **not** `§7`'s priority order. The policy ranks; this only
 * lists.
 */
export const R3_CONTEXT_KINDS = Object.freeze([
  "fetch_order",
  "fetch_payment",
  "fetch_refund",
  "fetch_settlement_recon",
] as const);

export interface BuildContextOptions {
  /**
   * Offer only probes with a committed source. Defaults to `true`.
   *
   * `false` is for tests that exercise `PREREGISTRATION.md §7`'s full ranking;
   * a real run must not propose what it cannot dispatch.
   */
  readonly dispatchableOnly?: boolean;
}

export function buildAvailableProbes(
  context: AvailableProbeContext,
  universe: ObservationUniverse,
  options: BuildContextOptions = {},
): readonly R3AvailableProbe[] {
  const dispatchableOnly = options.dispatchableOnly ?? true;
  const byKind: Record<(typeof R3_CONTEXT_KINDS)[number], readonly string[]> = {
    fetch_order: context.order_ids ?? [],
    fetch_payment: context.payment_ids ?? [],
    fetch_refund: context.refund_ids ?? [],
    fetch_settlement_recon: context.settlement_ids ?? [],
  };

  const out: R3AvailableProbe[] = [];
  for (const probe of R3_CONTEXT_KINDS) {
    if (dispatchableOnly && !isDispatchable(probe)) continue;
    const eligible = [...new Set(byKind[probe])]
      .filter((id) => universe.hasEntityId(id))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (eligible.length === 0) continue;
    out.push(Object.freeze({ probe, argument_ids: Object.freeze(eligible) }));
  }
  return Object.freeze(out);
}

export interface ProbeRunInput {
  readonly runId: RunId;
  /**
   * `DATA_MODEL.md §11`'s `ComponentId`, supplied by the caller.
   *
   * `S3`'s `DecomposedComponent` carries `target_ids`, `member_obs_ids`, `size`
   * and `total_value_paise` and **mints no id** — the same deliberate omission
   * that leaves `solve_status` to `S4`. Deriving one here would be inventing an
   * id grammar `DATA_MODEL.md §0` rule 3 does not state.
   */
  readonly compId: string;
  /**
   * The only thing that differs between `ASSAY` and `A3-NOLLM`
   * (`EVALUATION_SPEC.md §3.2`).
   */
  readonly provider: LlmProvider;
  /** `S4`'s input, minus the evidence this loop accumulates. */
  readonly solveInput: Omit<SolveInput, "recon_reports" | "probe_attempts">;
  readonly universe: ObservationUniverse;
  /**
   * The ids this target may offer `R3`, or a function of the component's loop
   * state returning them — read afresh on every iteration, so a composition can
   * withdraw what it has already asked (Work Order 3c: *"the component's
   * settlement ids minus those already probed"*). Either way the three filters
   * of {@link buildAvailableProbes} run over what it returns.
   */
  readonly context: AvailableProbeContext | ((state: ProbeLoopState) => AvailableProbeContext);
  readonly certificate: R3CertificateSummary;
  /** `§6.2`'s second argument, an opaque string. `M31` is not resolved here. */
  readonly reconDateScope: string;
  /**
   * The probe executor the composition root bound (M63), or absent.
   *
   * Absent is every arm but `ASSAY-PROBE`: the composition then offers `R3` an
   * empty context, so no call can be offered and nothing is dispatched. A call
   * offered with no executor bound is a composition defect and throws
   * {@link ProbeExecutorUnboundError} rather than being answered from nowhere.
   */
  readonly executor?: ProbeExecutor;
  /** Deterministic ids for the `Evidence` rows a result produced, per attempt. */
  readonly evidenceIdsFor?: (attempt: number) => readonly EvidenceId[];
  readonly probeIdFor?: (attempt: number) => ProbeId;
  readonly contextOptions?: BuildContextOptions;
  /**
   * The component's loop state so far — `P_max` is *"a budget per component"*
   * (`RECONCILIATION_SPEC.md §6.2`), not per target.
   *
   * A component with several targets runs this loop once per AMBIGUOUS target;
   * each run continues from the state the previous one returned, so the budget,
   * the accumulated reports and `probes_attempted` are the component's. Absent
   * means no probe has been spent on the component yet, which is
   * `initialState(compId)` exactly — so a caller that spends no probe is
   * unchanged by threading it (register row `DATA_MODEL.md §22.2` M64).
   */
  readonly prior?: ProbeLoopState;
}

/**
 * A call was offered for dispatch and no executor is bound.
 *
 * Unreachable from the composition, which offers `R3` an empty context whenever
 * no executor is bound (M63): with nothing offered, nothing can be proposed that
 * survives the allowlist and pre-call `I6`. Thrown rather than answered, because
 * an empty answer would spend `P_max` on a probe that never ran.
 */
export class ProbeExecutorUnboundError extends Error {
  constructor(compId: string) {
    super(
      `a probe call was offered for component ${JSON.stringify(compId)} but no probe executor ` +
        `is bound; the composition root binds one (DATA_MODEL.md §22.2 M63), and without it the ` +
        `context offered to R3 must be empty`,
    );
    this.name = "ProbeExecutorUnboundError";
  }
}

/**
 * A `prior` state that belongs to another component.
 *
 * A caller contract violation: carrying one component's spent budget into
 * another would let a component run past `P_max` on someone else's account, or
 * be stopped by budget it never spent.
 */
export class ProbeStateComponentMismatchError extends Error {
  constructor(expected: string, received: string) {
    super(
      `probe loop state for component ${JSON.stringify(received)} was passed to the loop ` +
        `for ${JSON.stringify(expected)}; P_max is a budget per component ` +
        `(RECONCILIATION_SPEC.md §6.2) and is never shared across components`,
    );
    this.name = "ProbeStateComponentMismatchError";
  }
}

function defaultProbeId(compId: string, attempt: number): ProbeId {
  return `prb_${compId}_${String(attempt)}` as ProbeId;
}

/**
 * Drive `§6.2`'s loop for one target to completion, on its component's budget.
 *
 * Terminates on every path: `decide` stops at `P_max`, a decline stops, and a
 * rejected proposal stops (`N1`, spec 1.4.25) — there is no branch that re-issues
 * a proposal, so no input can make this iterate more than `P_max` times. With
 * {@link ProbeRunInput.prior} threaded across a component's targets, no sequence
 * of calls can spend more than `P_max` on one component either: every call
 * starts where the last one stopped, and `decide` reads the component's count.
 */
export async function runProbeLoop(input: ProbeRunInput): Promise<ProbeRunResult> {
  const compId = input.compId;
  const probeIdFor = input.probeIdFor ?? ((n: number) => defaultProbeId(compId, n));
  const evidenceIdsFor = input.evidenceIdsFor ?? (() => []);

  if (input.prior !== undefined && input.prior.comp_id !== compId) {
    throw new ProbeStateComponentMismatchError(compId, input.prior.comp_id);
  }
  let state = input.prior ?? initialState(compId);
  const events: ProbeEventDraft[] = [];
  const calls: LlmCall[] = [];

  const resolve = (s: ProbeLoopState): SolveResult =>
    solve({
      ...input.solveInput,
      recon_reports: s.reports,
      probe_attempts: s.attempts,
    });

  let current = resolve(state);

  for (;;) {
    const next = decide(state, current);
    if (next.action === "ACCEPT") {
      return { solve: current, state, events, calls, stop: null };
    }
    if (next.action === "STOP") {
      return {
        solve: current,
        state,
        events,
        calls,
        stop: { certificate_reason: next.certificate_reason, rejection: null, argument: null },
      };
    }

    // §6.2: "The LLM (R3) proposes one probe from a closed enum." The context is
    // built here, before the provider is consulted, so both arms see it.
    const r3Input: R3Input = {
      role: "R3",
      comp_id: compId,
      certificate: input.certificate,
      available_probes: buildAvailableProbes(
        typeof input.context === "function" ? input.context(state) : input.context,
        input.universe,
        input.contextOptions ?? {},
      ),
      attempts: state.attempts,
      attempts_remaining: next.attempts_remaining,
      probes_attempted: state.probes_attempted.map((p) => p as string),
      probe_results: state.reports.map((r) => ({
        probe: "fetch_settlement_recon",
        argument_id: r.settlement_id,
        yielded: r.constituent_entity_ids.length > 0,
        returned_entity_ids: r.constituent_entity_ids,
      })),
      recon_date_scope: input.reconDateScope,
    };

    const adjudicated = await adjudicate<R3Output>(input.provider, {
      runId: input.runId,
      request: {
        role: "R3",
        schema: R3OutputSchema,
        systemPromptId: R3_SYSTEM_PROMPT_ID,
        input: r3Input,
        idAllowlist: r3Input.available_probes.flatMap((p) => [...p.argument_ids]),
      },
      // No `grounding` is passed. §4 boundary 2 states a rule for R1 and R4
      // only; `hasGroundingRule("R3") === false`, and a role with no rule passes
      // that check by ABSENCE of a rule rather than by one that always returns
      // true. Supplying a permissive rule here would look identical and mean the
      // opposite.
    });
    calls.push(...adjudicated.calls);

    // A response no provider could produce a usable value for is a decline: §12
    // degrades visibly rather than inventing a probe.
    const proposal: R3Proposal = adjudicated.value ?? { probe: "NO_USEFUL_PROBE" };

    const offered = offerR3Proposal(state, proposal, input.universe, current);
    if (offered.kind === "STOP") {
      return {
        solve: current,
        state,
        events,
        calls,
        stop: {
          certificate_reason: offered.certificate_reason,
          rejection: offered.rejection,
          argument: offered.argument,
        },
      };
    }

    const attempt = state.attempts + 1;
    if (input.executor === undefined) throw new ProbeExecutorUnboundError(compId);
    const detail: ProbeResultDetail = input.executor.execute(offered.call);
    const evidenceIds = evidenceIdsFor(attempt);
    const probeId = probeIdFor(attempt);

    // The answer is bound to its call twice over, by the same rule: once by
    // `acceptResult` for the state, once by `probeEventBody` for the event. The
    // event is minted from the accepted answer, never from the call alone.
    const accepted = acceptResult(state, offered.call, detail, probeId);
    const answeredBy = adjudicated.calls.at(-1);
    events.push(
      Object.freeze({
        body: probeEventBody({
          call: offered.call,
          result: detail,
          comp_id: compId,
          attempts_before: state.attempts,
          evidence_ids: evidenceIds,
        }),
        probe_id: probeId,
        proposer: Object.freeze({
          type: "llm" as const,
          llm_provider:
            answeredBy === undefined
              ? (adjudicated.acceptedFrom ?? input.provider.id)
              : answeringProvider(answeredBy, input.provider),
          model_id: answeredBy?.model_id ?? input.provider.modelId,
          prompt_hash: answeredBy?.system_prompt_hash ?? null,
          llm_call_id: answeredBy?.llm_call_id ?? null,
        }),
      }),
    );

    state = accepted;
    current = resolve(state);
  }
}
