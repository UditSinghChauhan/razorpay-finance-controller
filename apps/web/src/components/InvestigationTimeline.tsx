import { useInvestigation, type ApiState, type Investigation, type InvestigationStep } from "../hooks/useAssayApi.js";
import { formatCount, stateBadge } from "../lib/format.js";

/**
 * The agent's investigation: each narration a model read and each probe, in
 * chain order, from `GET /runs/:id/investigation`.
 *
 * Every figure is a passthrough of that response. The narration is untrusted
 * bank text and is rendered as text only. {@link InvestigationTimelineView}
 * takes the whole `ApiState`, so each branch renders from a value alone and is
 * assertable without a live API; {@link InvestigationTimeline} owns the fetch.
 */

/** Who took the step, in a reader's words. */
function whoRead(step: InvestigationStep): string {
  const provider = step.actor.llm_provider;
  if (provider === "offline" || step.actor.component === "engine.s1_offline_reader") return "Offline reader (no model)";
  if (step.actor.type !== "llm") return "Engine";
  return step.actor.model_id ?? provider ?? "model";
}

const STEP_LABEL: Readonly<Record<string, string>> = { ANCHOR: "Read narration", PROBE: "Probe" };

function StepRow({ step }: { step: InvestigationStep }): React.ReactElement {
  return (
    <tr>
      <td className="cell-id">{step.seq}</td>
      <td className="font-body-sm">{STEP_LABEL[step.kind] ?? step.kind}</td>
      <td className="font-body-sm">
        {whoRead(step)}
        {step.call?.cache_hit === true && <span className="text-muted"> (recorded)</span>}
      </td>
      <td className="cell-id" style={{ maxWidth: 360 }}>{step.narration ?? "—"}</td>
      <td>
        {step.subjects.map((s) => (
          <div key={s.obs_id} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 2 }}>
            <span className="cell-id" style={{ fontSize: 11 }}>{s.entity_id ?? s.obs_id}</span>
            {s.state !== null && <span className={stateBadge(s.state)} style={{ fontSize: 10 }}>{s.state}</span>}
          </div>
        ))}
      </td>
    </tr>
  );
}

function summary(inv: Investigation): string {
  const { asked, accepted, fallback } = inv.model_calls;
  if (asked === 0) return `No model was asked; ${formatCount(inv.steps.length)} steps were taken by the offline reader and the engine.`;
  return (
    `The model was asked ${formatCount(asked)} times and ${formatCount(accepted)} answers passed the ` +
    `schema, allowlist and grounding checks; ${formatCount(fallback)} fell back to the offline reader. ` +
    `Each decision below was still made by the deterministic engine.`
  );
}

export function InvestigationTimelineView({ state }: { state: ApiState<Investigation> }): React.ReactElement | null {
  if (state.loading) return <p className="font-body-sm text-muted">Loading the investigation…</p>;
  if (state.error !== null) return <p className="font-body-sm text-muted">Investigation unavailable: {state.error}</p>;
  const inv = state.data;
  if (inv === null || inv.steps.length === 0) return null;
  return (
    <div className="card" style={{ padding: "var(--space-md)", marginBottom: "var(--space-lg)" }}>
      <p className="font-label-caps font-label-section" style={{ marginBottom: "var(--space-sm)" }}>
        Investigation timeline
      </p>
      <p className="font-body-sm text-muted" style={{ lineHeight: 1.6, maxWidth: 780, marginBottom: "var(--space-sm)" }}>
        {summary(inv)}
      </p>
      <div className="scroll-x">
        <table className="data-table" style={{ minWidth: 680 }}>
          <thead>
            <tr>
              <th>#</th>
              <th>Step</th>
              <th>Who</th>
              <th>Bank narration</th>
              <th>Led to</th>
            </tr>
          </thead>
          <tbody>
            {inv.steps.map((step) => (
              <StepRow key={step.evt_id} step={step} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function InvestigationTimeline({ runId }: { runId: string }): React.ReactElement | null {
  return <InvestigationTimelineView state={useInvestigation(runId)} />;
}
