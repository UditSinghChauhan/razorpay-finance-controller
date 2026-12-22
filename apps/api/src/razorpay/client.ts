import type { z } from "zod";

import {
  OrderSchema,
  PaymentSchema,
  RefundSchema,
  isOrderId,
  isPaymentId,
  isRefundId,
  type Order,
  type Payment,
  type Refund,
} from "@assay/domain";

/**
 * A read-only Razorpay client for **test mode**, and the only code in ASSAY
 * that talks to Razorpay.
 *
 * - **Four reads, no writes.** The closed set below is the whole surface: no
 *   method takes a path, a URL or an HTTP verb, so there is nothing to point
 *   elsewhere. Ids are checked against `DATA_MODEL.md §0` rule 3's grammar
 *   before a path is built.
 * - **Test keys only.** A key id that does not start with `rzp_test_` is
 *   refused before any request, so a live key in `.env` cannot reach this code.
 * - **Projected, not passed through.** Each response is cut down to the fields
 *   `packages/domain`'s strict schemas declare and parsed by them. Free text
 *   and personal data (`notes`, `description`, `email`, `contact`, `vpa`,
 *   `receipt`) are dropped here and never stored. A response that does not fit
 *   the schema is an error that names the field, so drift in Razorpay's API
 *   fails loudly at the read that met it.
 *
 * A run never calls this. Responses are recorded once and the run reads the
 * recording, so every run stays offline and replays byte for byte.
 */

export const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";

export interface RazorpayTestCredentials {
  readonly keyId: string;
  readonly keySecret: string;
}

export class RazorpayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RazorpayError";
  }
}

/** `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`, refused unless they are test keys. */
export function testCredentialsFrom(env: Readonly<Record<string, string | undefined>>): RazorpayTestCredentials {
  const keyId = env["RAZORPAY_KEY_ID"]?.trim() ?? "";
  const keySecret = env["RAZORPAY_KEY_SECRET"]?.trim() ?? "";
  if (keyId === "" || keySecret === "") {
    throw new RazorpayError("RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must both be set in .env.");
  }
  if (!keyId.startsWith("rzp_test_")) {
    throw new RazorpayError("RAZORPAY_KEY_ID is not a test-mode key (rzp_test_…); ASSAY uses test mode only.");
  }
  return { keyId, keySecret };
}

export interface RazorpayReader {
  readonly order: (id: string) => Promise<Order>;
  readonly payment: (id: string) => Promise<Payment>;
  readonly refund: (id: string) => Promise<Refund>;
  /** `GET /v1/orders/{id}/payments`: every attempt on the order, failed ones included. */
  readonly orderPayments: (id: string) => Promise<readonly Payment[]>;
}

export interface RazorpayReaderOptions {
  readonly credentials: RazorpayTestCredentials;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

type Raw = Record<string, unknown>;

/** Keep only `fields` of `raw`, so strict parsing judges the declared subset. */
function pick(raw: Raw, fields: readonly string[]): Raw {
  return Object.fromEntries(fields.filter((f) => f in raw).map((f) => [f, raw[f]]));
}

const ORDER_FIELDS = Object.keys(OrderSchema.shape);
const PAYMENT_FIELDS = Object.keys(PaymentSchema.shape);
const REFUND_FIELDS = Object.keys(RefundSchema.shape);

function project<T>(what: string, raw: unknown, schema: z.ZodType<T>, fields: readonly string[]): T {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new RazorpayError(`${what}: Razorpay answered with something other than a JSON object.`);
  }
  const parsed = schema.safeParse(pick(raw as Raw, fields));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const at = issue === undefined ? "" : issue.path.map(String).join(".");
  throw new RazorpayError(`${what}: field "${at}" does not fit ASSAY's schema (${issue?.message ?? "invalid"}).`);
}

export const projectOrder = (raw: unknown): Order => project("order", raw, OrderSchema, ORDER_FIELDS);
export const projectPayment = (raw: unknown): Payment => project("payment", raw, PaymentSchema, PAYMENT_FIELDS);
export const projectRefund = (raw: unknown): Refund => project("refund", raw, RefundSchema, REFUND_FIELDS);

function requireId(id: string, valid: (v: string) => boolean, grammar: string): string {
  if (!valid(id)) throw new RazorpayError(`${JSON.stringify(id)} is not a ${grammar} id.`);
  return id;
}

export function razorpayReader(options: RazorpayReaderOptions): RazorpayReader {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const auth = `Basic ${Buffer.from(`${options.credentials.keyId}:${options.credentials.keySecret}`).toString("base64")}`;

  async function get(path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchFn(`${RAZORPAY_API_BASE}${path}`, {
        method: "GET",
        headers: { Authorization: auth, Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === "TimeoutError";
      throw new RazorpayError(timedOut ? `GET ${path} timed out after ${String(timeoutMs)} ms.` : `GET ${path} did not reach Razorpay.`);
    }
    if (!response.ok) {
      // Razorpay's own error code is safe to show; the body is not echoed.
      const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null;
      const code = typeof body?.error?.code === "string" ? ` (${body.error.code})` : "";
      throw new RazorpayError(`GET ${path} answered HTTP ${String(response.status)}${code}.`);
    }
    return response.json();
  }

  return Object.freeze({
    order: async (id: string) => projectOrder(await get(`/orders/${requireId(id, isOrderId, "order_")}`)),
    payment: async (id: string) => projectPayment(await get(`/payments/${requireId(id, isPaymentId, "pay_")}`)),
    refund: async (id: string) => projectRefund(await get(`/refunds/${requireId(id, isRefundId, "rfnd_")}`)),
    orderPayments: async (id: string) => {
      const body = await get(`/orders/${requireId(id, isOrderId, "order_")}/payments`);
      const items = (body as { items?: unknown }).items;
      if (!Array.isArray(items)) throw new RazorpayError("order payments: expected a collection with items.");
      return items.map(projectPayment);
    },
  });
}
