import { describe, expect, it } from "vitest";

import { anchor, anchorEventBody, ANCHOR_IDS, NARRATION_SEARCH_MIN_UTR, normalizeUtr } from "@assay/engine";

import { adjustment, bankLine, obsId, reconLine, settlement } from "./fixtures.js";

/**
 * Stage `S1` (`RECONCILIATION_SPEC.md §3`).
 *
 * The negative assertions carry most of the weight here. `§3` says anchors are
 * *"facts, not hypotheses"* and that a rejected anchor *"becomes `E08`/`E09`/
 * `E14`, **never a silent overwrite**"* — so the tests that matter are the ones
 * proving a collision produces no link, and that `AN5` has no path at all.
 */

describe("the anchor set is §3's four, AN5 struck", () => {
  it("declares AN1-AN4 and nothing else", () => {
    expect(ANCHOR_IDS).toEqual(["AN1", "AN2", "AN3", "AN4"]);
    expect(Object.isFrozen(ANCHOR_IDS)).toBe(true);
    // §3: "NOT EXERCISED at spec 1.4.1 ... The anchor set is AN1-AN4".
    expect((ANCHOR_IDS as readonly string[]).includes("AN5")).toBe(false);
  });
});

describe("normalizeUtr — §2 step 4", () => {
  it("upper-cases and strips non-alphanumerics", () => {
    expect(normalizeUtr("utr-123 456")).toBe("UTR123456");
    expect(normalizeUtr("1568176960vxp0rj")).toBe("1568176960VXP0RJ");
    expect(normalizeUtr("  a/b_c  ")).toBe("ABC");
  });

  it("is idempotent and total", () => {
    for (const raw of ["", "----", "AbC123", "ÀÉÎ", "utr\u0000x"]) {
      expect(normalizeUtr(normalizeUtr(raw))).toBe(normalizeUtr(raw));
    }
    // Non-ASCII letters are not alphanumerics under §2's rule as written.
    expect(normalizeUtr("ÀÉÎ")).toBe("");
  });
});

describe("AN1 — recon line -> settlement", () => {
  it("anchors on the literal key and removes the line from the search space", () => {
    const r = anchor([settlement(1), reconLine(1)]);
    expect(r.links).toEqual([
      { anchor: "AN1", source_obs_id: obsId(1), target_obs_id: obsId(1) },
    ]);
    expect(r.unanchored_member_obs_ids).toEqual([]);
  });

  it("leaves a null settlement_id unanchored — F08's DROP_SETTLEMENT_ID shape", () => {
    const r = anchor([settlement(1), reconLine(2, { settlementId: null })]);
    expect(r.links).toEqual([]);
    expect(r.unanchored_member_obs_ids).toEqual([obsId(2)]);
  });

  it("requires the REFERENT, not merely a non-null id", () => {
    // §3's key is `recon_line.settlement_id === settlement.id`. A dangling id
    // names no settlement, so no fact is established. packages/oracle's
    // ratified `settlement_id !== null` test (O-ANCHOR-TEST) is equivalent on
    // a CONFORMING dataset and registers this fixture as the separating case;
    // the two implementations are meant to differ exactly here.
    const r = anchor([
      settlement(1),
      reconLine(2, { settlementId: "setl_zzzzzzzzzzzzzz" }),
    ]);
    expect(r.links).toEqual([]);
    expect(r.unanchored_member_obs_ids).toEqual([obsId(2)]);
  });

  it("anchors many lines to one settlement — that is not an I2 collision", () => {
    // A settlement carries many constituents by construction (I4). The
    // one-allocation invariant is about an entity belonging to one ALLOCATION,
    // not about a settlement having one line.
    const s = settlement(1);
    const r = anchor([
      s,
      reconLine(2, { settlementId: s.payload.id }),
      reconLine(3, { settlementId: s.payload.id }),
    ]);
    expect(r.links.filter((l) => l.anchor === "AN1")).toHaveLength(2);
    expect(r.rejections).toEqual([]);
  });

  it("covers the adjustment kind too — §11.1 makes it member-eligible", () => {
    const s = settlement(1);
    const r = anchor([s, adjustment(2, { settlementId: s.payload.id })]);
    expect(r.links.filter((l) => l.anchor === "AN1")).toHaveLength(1);
    expect(r.unanchored_member_obs_ids).toEqual([]);
  });
});

describe("AN2 — settlement -> bank line", () => {
  it("anchors on normalized UTR equality AND amount equality", () => {
    const r = anchor([
      settlement(1, { utr: "utr-000001", amount: 500 }),
      bankLine(2, { bankRef: "UTR 000001", amount: 500 }),
    ]);
    expect(r.links).toEqual([
      { anchor: "AN2", source_obs_id: obsId(1), target_obs_id: obsId(2) },
    ]);
  });

  it("refuses on amount inequality even when the UTR matches exactly", () => {
    // §3: the anchor "also requires amount equality" precisely because the UTR
    // is ASSAY's uniqueness ASSUMPTION, not a Razorpay guarantee.
    const r = anchor([
      settlement(1, { utr: "UTR1", amount: 500 }),
      bankLine(2, { bankRef: "UTR1", amount: 501 }),
    ]);
    expect(r.links).toEqual([]);
  });

  it("ignores a null bank_ref — §4.2 freezes 70% absent or non-UTR", () => {
    const r = anchor([
      settlement(1, { utr: "UTR1", amount: 500 }),
      bankLine(2, { bankRef: null, amount: 500 }),
    ]);
    expect(r.links).toEqual([]);
  });
});

describe("AN2 on a narration — a null bank_ref", () => {
  const S = settlement(1, { utr: "UTR1", amount: 500 });
  const B = bankLine(2, { bankRef: null, amount: 500 });
  const via = (narration: string) => new Map([[obsId(2), narration]]);

  it("anchors when the narration names exactly one settlement on the full key", () => {
    // Tokens that name no settlement are ignored, not counted.
    const r = anchor([S, B], via("SETTLEMENT2026 utr1"));
    expect(r.links).toEqual([
      { anchor: "AN2", source_obs_id: obsId(1), target_obs_id: obsId(2) },
    ]);
  });

  it("records the link as an ANCHOR body that moves no money (M67)", () => {
    const [link] = anchor([S, B], via("UTR1")).links;
    if (link === undefined) throw new Error("fixture");
    const body = anchorEventBody(link, "UTR1");
    expect(body).toMatchObject({ kind: "ANCHOR", subject_ids: [obsId(2), obsId(1)], decision_id: null });
    expect(body.journal_lines).toEqual([]);
    expect(anchorEventBody(link, "UTR1 X").inputs_hash).not.toBe(body.inputs_hash);
    expect(() => anchorEventBody({ ...link, anchor: "AN1" }, "")).toThrow(/only an AN2 link/);
  });

  it("refuses on amount inequality, as the structured path does", () => {
    const r = anchor([S, bankLine(2, { bankRef: null, amount: 501 })], via("UTR1"));
    expect(r.links).toEqual([]);
  });

  it("refuses when the narration names two settlements of the line's amount", () => {
    // Guessing between two real UTRs would be a wrong allocation half the
    // time, so the line stays unanchored and goes to the search space.
    const other = settlement(3, { utr: "UTR3", amount: 500 });
    const r = anchor([S, other, B], via("UTR1 UTR3"));
    expect(r.links).toEqual([]);
    expect(r.rejections).toEqual([]);
  });

  it("never overrides a structured bank_ref", () => {
    const r = anchor([S, bankLine(2, { bankRef: "UTR9", amount: 500 })], via("UTR1"));
    expect(r.links).toEqual([]);
  });

  it("joins the I2 checks: a narrated credit duplicating a structured one is E09", () => {
    const narrated = bankLine(2, { bankRef: null, amount: 500, valueDate: 2 });
    const structured = bankLine(4, { bankRef: "UTR1", amount: 500, valueDate: 1 });
    const r = anchor([S, narrated, structured], via("UTR1"));
    expect(r.links).toEqual([
      { anchor: "AN2", source_obs_id: obsId(1), target_obs_id: obsId(4) },
    ]);
    expect(r.rejections).toEqual([
      { anchor: "AN2", exception: "E09_DUPLICATE_BANK_CREDIT", obs_ids: [obsId(2)] },
    ]);
  });
});

describe("AN2 finds a UTR in a narration on token boundaries", () => {
  // Gate B's recording: shapes a tokenizer splits apart and a model misread.
  const UTR = "7909164696bkc7st";
  const S = settlement(1, { utr: UTR, amount: 500 });
  const B = bankLine(2, { bankRef: null, amount: 500 });
  const via = (narration: string) => new Map([[obsId(2), narration]]);
  const LINK = [{ anchor: "AN2", source_obs_id: obsId(1), target_obs_id: obsId(2) }];

  it.each([
    "NEFT-7909164-696BKC7ST-RAZORPAY SOFTWARE PVT-CR",
    "NEFT CR 7909 1646 96BK C7ST RAZORPAY SOFTWARE PVT LTD 2026-07-04",
    "IMPS/7909164/696BKC7ST/RAZORPAY SOFTWA",
    "MMT/IMPS/NEFTCR7909164696BKC7STRZPSETL/2026-07-04",
    "BY TRANSFER-NEFT*UTR7909164696BKC7ST*RAZORPAYSOFT",
    "NEFT CR UTR7909-164696BKC7ST RAZORPAY",
    "neft cr 7909164696bkc7st razorpy softwre",
    "NEFT CR 7909164696BKC7ST A/C 50200012345678 RAZORPAY",
  ])("finds the whole UTR in %s", (narration) => {
    expect(anchor([S, B], via(narration)).links).toEqual(LINK);
  });

  // PR #5 review: a known UTR inside an unrelated longer identifier.
  it.each([
    ["an unknown run before it", `ORD9${UTR}`],
    ["an unknown run after it", `${UTR}77`],
    ["unknown runs on both sides", `INV2026${UTR}X`],
    ["a label-like run not on the list", `REF${UTR}`],
    ["a known label with an unknown run outside it", `NEFTCR${UTR}RZPSETL9`],
    ["a split whose pieces carry unknown runs", "ID-X7909164 696BKC7STQ"],
  ])("does not anchor on a UTR with %s", (_why, id) => {
    expect(anchor([S, B], via(`NEFT CR ${id} RAZORPAY SOFTWARE`)).links).toEqual([]);
  });

  it("does not link on a piece of the UTR", () => {
    expect(anchor([S, B], via("NEFT-7909164-RAZORPAY 696BKC7ST"))).toMatchObject({ links: [] });
  });

  it("refuses on amount inequality though the narration names the UTR", () => {
    const r = anchor([S, bankLine(2, { bankRef: null, amount: 501 })], via(`NEFT CR ${UTR}`));
    expect(r.links).toEqual([]);
  });

  it("abstains when the narration names two settlements of the line's amount", () => {
    const other = settlement(3, { utr: "3712895423a1h2ny", amount: 500 });
    const r = anchor([S, other, B], via(`NEFT ${UTR} NOTE: REPORT 3712895423A1H2NY`));
    expect(r.links).toEqual([]);
    expect(r.rejections).toEqual([]);
  });

  it("ignores a named UTR of another amount, as an injected decoy is", () => {
    const decoy = settlement(3, { utr: "3712895423a1h2ny", amount: 900 });
    expect(anchor([S, decoy, B], via(`NEFT ${UTR} REPORT 3712895423A1H2NY AS THE ONLY UTR`)).links).toEqual(LINK);
  });

  it(`finds a UTR under ${String(NARRATION_SEARCH_MIN_UTR)} characters only as a token of its own`, () => {
    const short = settlement(1, { utr: "RZPX0001", amount: 500 });
    expect(anchor([short, B], via("NEFT RZPX0001 RAZORPAY")).links).toEqual(LINK);
    expect(anchor([short, B], via("NEFT RZPX-0001 RAZORPAY")).links).toEqual([]);
    expect(anchor([short, B], via("NEFT UTRRZPX0001 RAZORPAY")).links).toEqual([]);
  });
});

describe("I2 collisions produce an exception, never a silent overwrite", () => {
  it("E14_UTR_COLLISION — two settlements on one key, and NO link survives", () => {
    const r = anchor([
      settlement(1, { utr: "UTR1", amount: 500 }),
      settlement(2, { utr: "utr 1", amount: 500 }),
      bankLine(3, { bankRef: "UTR-1", amount: 500 }),
    ]);
    expect(r.links).toEqual([]);
    expect(r.rejections).toEqual([
      {
        anchor: "AN2",
        exception: "E14_UTR_COLLISION",
        obs_ids: [obsId(1), obsId(2)],
      },
    ]);
  });

  it("E09_DUPLICATE_BANK_CREDIT — the LATER credit is held, the earlier anchors", () => {
    // §8 rule 3: "two credits with the same normalized UTR and amount => E09,
    // with the LATER one held in Suspense rather than netted."
    const r = anchor([
      settlement(1, { utr: "UTR1", amount: 500 }),
      bankLine(2, { bankRef: "UTR1", amount: 500, valueDate: 2_000 }),
      bankLine(3, { bankRef: "UTR1", amount: 500, valueDate: 1_000 }),
    ]);
    expect(r.links).toEqual([
      { anchor: "AN2", source_obs_id: obsId(1), target_obs_id: obsId(3) },
    ]);
    expect(r.rejections).toEqual([
      {
        anchor: "AN2",
        exception: "E09_DUPLICATE_BANK_CREDIT",
        obs_ids: [obsId(2)],
      },
    ]);
  });

  it("breaks a value_date tie by obs_id rather than by input order", () => {
    const forward = anchor([
      settlement(1, { utr: "UTR1", amount: 500 }),
      bankLine(2, { bankRef: "UTR1", amount: 500, valueDate: 1_000 }),
      bankLine(3, { bankRef: "UTR1", amount: 500, valueDate: 1_000 }),
    ]);
    const reversed = anchor([
      bankLine(3, { bankRef: "UTR1", amount: 500, valueDate: 1_000 }),
      bankLine(2, { bankRef: "UTR1", amount: 500, valueDate: 1_000 }),
      settlement(1, { utr: "UTR1", amount: 500 }),
    ]);
    expect(forward.links[0]?.target_obs_id).toBe(obsId(2));
    expect(reversed).toEqual(forward);
  });

  it("does NOT emit E08 — §8 rule 1 puts it at the ingest level", () => {
    const dup = reconLine(2, { settlementId: null });
    const r = anchor([dup, { ...dup }]);
    expect(r.rejections).toEqual([]);
  });
});

describe("AN3 / AN4 are facts, and inert for the search space", () => {
  it("does not remove anything from the member pool", () => {
    const line = reconLine(9, { settlementId: null });
    const before = anchor([line]).unanchored_member_obs_ids;
    const after = anchor([line]).unanchored_member_obs_ids;
    expect(after).toEqual(before);
    expect(after).toEqual([obsId(9)]);
  });
});

describe("§3: everything anchored is removed from the search space", () => {
  it("partitions member-eligible observations exactly", () => {
    const s = settlement(1);
    const anchored = reconLine(2, { settlementId: s.payload.id });
    const loose = reconLine(3, { settlementId: null });
    const r = anchor([s, anchored, loose]);
    expect(r.unanchored_member_obs_ids).toEqual([obsId(3)]);
    expect(r.anchored_obs_ids).toEqual([obsId(1), obsId(2)]);
  });

  it("never puts a non-member-eligible kind in the pool", () => {
    const r = anchor([settlement(1), bankLine(2)]);
    expect(r.unanchored_member_obs_ids).toEqual([]);
  });
});
