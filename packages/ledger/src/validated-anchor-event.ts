/**
 * `ValidatedAnchorEvent` — the S1 → ledger boundary type for an anchor a model
 * read out of a narration (register row `DATA_MODEL.md §22.2` **M67**).
 *
 * `DATA_MODEL.md §16` declares `ANCHOR` a chain kind and nothing appended one,
 * so a decision whose bank line was matched through `R1`'s reading of its
 * narration carried no trace of the model on the chain: its `RECONCILE` actor
 * is deterministic by construction (`§16`), and the call lived only in
 * `RunEvidence.llm_calls`. This type is what `postAnchorEvent` accepts so that
 * the step a model influenced is recorded with the model that influenced it.
 *
 * It mirrors {@link ValidatedProbeEvent}: no journal line, no certificate, no
 * `decision_id`, the literal kind, a non-exported brand, and a single widening
 * — in `packages/engine/src/s1-anchor.ts`'s `anchorEventBody`, which mints a
 * body only from an established `AN2` link.
 */

import type { Sha256 } from "@assay/domain";

import type { EvidenceId } from "./events.js";

/** Never exported; see `validated-probe-event.ts`. */
declare const ANCHOR_EVENT_BRAND: unique symbol;

export interface ValidatedAnchorEvent {
  readonly [ANCHOR_EVENT_BRAND]: true;
  readonly kind: "ANCHOR";
  /** The bank line, then the settlement it was anchored to. */
  readonly subject_ids: readonly string[];
  readonly evidence_ids: readonly EvidenceId[];
  /** An anchor is not a decision; see `ValidatedProbeEvent.decision_id`. */
  readonly decision_id: null;
  /** The link and the candidate references S1 read it from. */
  readonly inputs_hash: Sha256;
  readonly journal_lines: readonly [];
  readonly certificate: null;
}
