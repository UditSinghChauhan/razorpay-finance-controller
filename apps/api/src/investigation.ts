import type { EventActor, LedgerEvent } from "@assay/ledger";
import type { LlmCall, LlmCallOutcome } from "@assay/llm";

import type { StoredRun } from "./registry.js";

/**
 * The agent's investigation, read off the sealed chain: every step that looked
 * for evidence (a model's reading of a narration, a probe), in chain order,
 * each with the model call it cites and the decisions it touched.
 *
 * Nothing is recomputed. Steps are the run's own `ANCHOR` and `PROBE` events;
 * a call is the `§19` record whose `llm_call_id` the event's actor names; a
 * touched decision is the one the run minted for a subject observation. The
 * narration is the untrusted text the model was given, shown as data.
 */

export interface InvestigationCall {
  readonly role: LlmCall["role"];
  readonly provider: LlmCall["provider"];
  readonly model_id: string;
  readonly outcome: LlmCallOutcome;
  /** `true` when the answer came from the committed recording, not a network. */
  readonly cache_hit: boolean;
}

export interface InvestigationSubject {
  readonly obs_id: string;
  readonly entity_id: string | null;
  readonly decision_id: string | null;
  readonly state: string | null;
}

export interface InvestigationStep {
  readonly seq: number;
  readonly evt_id: string;
  readonly kind: LedgerEvent["kind"];
  readonly ts: number;
  readonly actor: EventActor;
  readonly call: InvestigationCall | null;
  readonly narration: string | null;
  readonly subjects: readonly InvestigationSubject[];
}

export interface Investigation {
  readonly run_id: string;
  readonly llm_provider: StoredRun["llm_provider"];
  /** Calls put to the model (or its recording), those it passed, and offline fallbacks. */
  readonly model_calls: { readonly asked: number; readonly accepted: number; readonly fallback: number };
  readonly steps: readonly InvestigationStep[];
}

const STEP_KINDS: ReadonlySet<string> = new Set(["ANCHOR", "PROBE"]);

export function investigation(stored: StoredRun): Investigation {
  const { evidence } = stored.result;
  const calls = new Map(evidence.llm_calls.map((c) => [c.llm_call_id as string, c]));
  const decisionByObs = new Map(evidence.decisions.map((d) => [d.obs_id as string, d]));
  const asked = evidence.llm_calls.filter((c) => c.provider !== "offline");

  const steps = evidence.chain.events
    .filter((e) => STEP_KINDS.has(e.kind))
    .map((e): InvestigationStep => {
      const call = e.actor.llm_call_id === null ? undefined : calls.get(e.actor.llm_call_id);
      return {
        seq: e.seq,
        evt_id: e.evt_id,
        kind: e.kind,
        ts: e.ts,
        actor: e.actor,
        call:
          call === undefined
            ? null
            : {
                role: call.role,
                provider: call.provider,
                model_id: call.model_id,
                outcome: call.outcome,
                cache_hit: call.cache_hit,
              },
        // An anchor's first subject is the bank line whose narration was read.
        narration: e.kind === "ANCHOR" ? (stored.narrations.get(e.subject_ids[0] ?? "") ?? null) : null,
        subjects: e.subject_ids.map((obsId) => {
          const d = decisionByObs.get(obsId);
          return {
            obs_id: obsId,
            entity_id: d?.entity_id ?? null,
            decision_id: d === undefined ? null : d.decision_id,
            state: d?.state ?? null,
          };
        }),
      };
    });

  return {
    run_id: stored.run_id,
    llm_provider: stored.llm_provider,
    model_calls: {
      asked: asked.length,
      accepted: asked.filter((c) => c.outcome === "accepted").length,
      fallback: evidence.llm_calls.length - asked.length,
    },
    steps,
  };
}
