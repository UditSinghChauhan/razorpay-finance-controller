import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";
import { OrderSchema, PaymentSchema, RefundSchema, type Order, type Payment, type Refund } from "@assay/domain";

import type { RazorpayReader } from "./client.js";
import type { SeedEntry } from "./seed.js";

/**
 * The committed record of the test-mode objects, read through the GET-only
 * reader and already projected onto ASSAY's schemas. A run reads this file and
 * never Razorpay, so it needs no key and replays byte for byte.
 */
export const RAZORPAY_FIXTURE_DIR = "fixtures/razorpay-test";

export interface RazorpaySnapshot {
  readonly orders: readonly Order[];
  readonly payments: readonly Payment[];
  readonly refunds: readonly Refund[];
}

const SnapshotSchema = z.strictObject({
  orders: z.array(OrderSchema),
  payments: z.array(PaymentSchema),
  refunds: z.array(RefundSchema),
});

const byId = <T extends { readonly id: string }>(rows: Iterable<T>): T[] =>
  [...new Map([...rows].map((r) => [r.id, r])).values()].sort((a, b) => (a.id < b.id ? -1 : 1));

/** Every order the seed paid, every attempt on each, and every refund it made. */
export async function recordSnapshot(reader: RazorpayReader, entries: readonly SeedEntry[]): Promise<RazorpaySnapshot> {
  const orders: Order[] = [];
  const payments: Payment[] = [];
  const refunds: Refund[] = [];
  for (const e of entries) {
    if (e.order_id !== null) {
      orders.push(await reader.order(e.order_id));
      payments.push(...(await reader.orderPayments(e.order_id)));
    }
    if (e.refund_id !== null) refunds.push(await reader.refund(e.refund_id));
  }
  return { orders: byId(orders), payments: byId(payments), refunds: byId(refunds) };
}

/**
 * The snapshot, parsed by the same strict schemas, plus the links between its
 * objects: every payment's order and every refund's payment must be in it.
 */
export function parseSnapshot(raw: unknown): RazorpaySnapshot {
  const snapshot = SnapshotSchema.parse(raw);
  const orderIds = new Set(snapshot.orders.map((o) => o.id));
  const paymentIds = new Set(snapshot.payments.map((p) => p.id));
  for (const p of snapshot.payments) {
    if (p.order_id !== null && !orderIds.has(p.order_id)) throw new Error(`snapshot: payment ${p.id} names an order it does not hold.`);
  }
  for (const r of snapshot.refunds) {
    if (!paymentIds.has(r.payment_id)) throw new Error(`snapshot: refund ${r.id} names a payment it does not hold.`);
  }
  return snapshot;
}

export function loadSnapshot(path: string): RazorpaySnapshot | null {
  return existsSync(path) ? parseSnapshot(JSON.parse(readFileSync(path, "utf8"))) : null;
}
