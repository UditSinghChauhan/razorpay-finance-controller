import { describe, it } from "vitest";

import {
  postAnchorEvent,
  type EventStamp,
  type LedgerStore,
  type LedgerWriteState,
  type ValidatedAnchorEvent,
  type ValidatedProbeEvent,
} from "@assay/ledger";

/**
 * `postAnchorEvent` accepts only what `packages/engine` minted (M67), proved at
 * compile time as `validated-probe-event-brand.test-d.ts` proves it for a probe.
 */

declare const state: LedgerWriteState;
declare const stamp: EventStamp;
declare const store: LedgerStore;
declare const inputsHash: ValidatedAnchorEvent["inputs_hash"];
declare const probe: ValidatedProbeEvent;

describe("a hand-built ANCHOR body does not compile", () => {
  it("rejects a hand-built body at the entry point", () => {
    const parts = {
      kind: "ANCHOR" as const,
      subject_ids: [],
      evidence_ids: [],
      decision_id: null,
      inputs_hash: inputsHash,
      journal_lines: [] as const,
      certificate: null,
    };
    // @ts-expect-error — postAnchorEvent takes only the branded type
    postAnchorEvent(state, parts, stamp, store);
  });

  it("does not accept a probe in an anchor's place", () => {
    // @ts-expect-error — the probe brand is not the anchor brand
    postAnchorEvent(state, probe, stamp, store);
  });
});
