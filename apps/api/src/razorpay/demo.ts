import type { Observation, Payment, Refund } from "@assay/domain";
import { ingest, type IngestRequest, type SourceDocument } from "@assay/domain/s0-ingest";

import type { SeedEntry } from "./seed.js";
import type { RazorpaySnapshot } from "./snapshot.js";

/**
 * `demo/demo-razorpay`: a period whose orders, payments and refunds are the
 * real Razorpay test-mode objects in `fixtures/razorpay-test/`, unchanged.
 *
 * Test mode returns no settlements, so the settlement side is ASSAY's own: one
 * recon row per payment and refund, one settlement per batch, and the bank
 * credit each settlement lands as. The fee is Razorpay's standard 2% plus 18%
 * GST on the fee, so every row meets `DATA_MODEL.md §6`'s identities.
 *
 * Everything passes through the real `S0` ingest, and a rejected record fails
 * the build rather than vanishing from the file.
 */

export const DEMO_RAZORPAY_FILE = "demo/demo-razorpay/observations.jsonl";

const DAY = 86_400;
const FEE_BPS = 200;
const GST_BPS = 1_800;
/** 2026-12-29T00:00:00Z. A constant, never a clock read (`DATA_MODEL.md §16`). */
const INGESTED_AT = 1_798_502_400 as IngestRequest["ingested_at"];

/**
 * How the real objects settle. Batch 01's bank credit repeats its UTR. Batches
 * 02 and 03 each hold one ₹1,299 payment, so they settle the same net amount on
 * consecutive days, and their bank credits carry no reference.
 */
const BATCHES = [
  { suffix: "RZPDEMOBATCH01", cases: ["plain", "full-refund", "partial-refund"], bankRef: true },
  { suffix: "RZPDEMOBATCH02", cases: ["same-amount-a"], bankRef: false },
  { suffix: "RZPDEMOBATCH03", cases: ["same-amount-b"], bankRef: false },
] as const;

/** Half-up `n * rate / 10_000`, for a non-negative integer `n`. */
const bps = (n: number, rate: number): number => Math.floor((n * rate + 5_000) / 10_000);

function reconRow(
  object: Payment | Refund,
  batch: { settlementId: string; utr: string; settledAt: number },
  payment: Payment,
): Record<string, unknown> {
  const isPayment = object.entity === "payment";
  const feeExGst = isPayment ? bps(object.amount, FEE_BPS) : 0;
  const tax = bps(feeExGst, GST_BPS);
  const fee = feeExGst + tax;
  return {
    entity_id: object.id,
    type: object.entity,
    debit: isPayment ? 0 : object.amount,
    credit: isPayment ? object.amount - fee : 0,
    amount: object.amount,
    currency: "INR",
    fee,
    tax,
    on_hold: false,
    settled: true,
    created_at: object.created_at,
    settled_at: batch.settledAt,
    settlement_id: batch.settlementId,
    posted_at: null,
    credit_type: "default",
    payment_id: isPayment ? null : payment.id,
    settlement_utr: batch.utr,
    order_id: payment.order_id,
    method: payment.method,
    card_network: null,
    card_issuer: null,
    card_type: null,
    dispute_id: null,
  };
}

export function demoDocuments(snapshot: RazorpaySnapshot, seed: readonly SeedEntry[]): SourceDocument[] {
  const find = <T extends { readonly id: string }>(rows: readonly T[], id: string | null, what: string): T => {
    const row = rows.find((r) => r.id === id);
    if (row === undefined) throw new Error(`demo: the snapshot has no ${what} ${String(id)}`);
    return row;
  };
  const recon: Record<string, unknown>[] = [];
  const settlements: Record<string, unknown>[] = [];
  const bank: Record<string, unknown>[] = [];

  BATCHES.forEach((spec, index) => {
    const cases = spec.cases.map((key) => {
      const entry = seed.find((s) => s.key === key);
      if (entry === undefined) throw new Error(`demo: the seed has no case ${key}`);
      const payment = find(snapshot.payments, entry.payment_id, "payment");
      const refund = entry.refund_id === null ? null : find(snapshot.refunds, entry.refund_id, "refund");
      return { payment, refund };
    });
    const last = Math.max(...cases.flatMap(({ payment, refund }) => [payment.created_at, refund?.created_at ?? 0]));
    const batch = {
      settlementId: `setl_${spec.suffix}`,
      utr: `UTR${spec.suffix}`,
      settledAt: last - (last % DAY) + (2 + index) * DAY,
    };
    let net = 0;
    for (const { payment, refund } of cases) {
      const row = reconRow(payment, batch, payment);
      recon.push(row);
      net += row.credit as number;
      if (refund !== null) {
        recon.push(reconRow(refund, batch, payment));
        net -= refund.amount;
      }
    }
    settlements.push({
      id: batch.settlementId,
      entity: "settlement",
      amount: net,
      status: "processed",
      fees: 0,
      tax: 0,
      utr: batch.utr,
      created_at: batch.settledAt,
    });
    bank.push({
      bank_line_id: `bnk_${spec.suffix}`,
      value_date: batch.settledAt + DAY,
      amount: net,
      direction: "credit",
      running_balance: null,
      bank_ref: spec.bankRef ? batch.utr : null,
    });
  });

  const records = (values: readonly unknown[]) => values.map((value, i) => ({ line: i + 1, value }));
  return [
    { source_system: "pg_orders", source_file: "pg_orders.jsonl", records: records(snapshot.orders) },
    { source_system: "pg_payments", source_file: "pg_payments.jsonl", records: records(snapshot.payments) },
    { source_system: "pg_refunds", source_file: "pg_refunds.jsonl", records: records(snapshot.refunds) },
    { source_system: "pg_recon", source_file: "pg_recon.jsonl", records: records(recon) },
    { source_system: "pg_settlements", source_file: "pg_settlements.jsonl", records: records(settlements) },
    { source_system: "bank_statement", source_file: "bank_statement.jsonl", records: records(bank) },
  ];
}

/** The dataset: `S0` over {@link demoDocuments}, refusing any reject, invariant failure or duplicate. */
export function demoObservations(snapshot: RazorpaySnapshot, seed: readonly SeedEntry[]): readonly Observation[] {
  const result = ingest({ documents: demoDocuments(snapshot, seed), ingested_at: INGESTED_AT });
  const refused = result.rejected.length + result.invariant_failures.length + result.duplicates.length;
  if (refused > 0) throw new Error(`demo: S0 refused ${String(refused)} record(s)`);
  return result.observations;
}

/** The file's exact bytes: one observation per line. */
export const demoJsonl = (observations: readonly Observation[]): string =>
  observations.map((o) => `${JSON.stringify(o)}\n`).join("");
