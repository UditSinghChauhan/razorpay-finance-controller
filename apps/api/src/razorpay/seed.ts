import { RAZORPAY_API_BASE, RazorpayError, type RazorpayTestCredentials } from "./client.js";

/**
 * The test-mode data the demo runs on, and the one place ASSAY writes to
 * Razorpay. It is a setup step the owner runs by hand with test keys; no run
 * and no API route reaches it, and the reader in `client.ts` stays GET-only.
 *
 * Each case is a Payment Link the owner pays in the browser with a test method
 * (Netbanking, then "Success" on Razorpay's demo bank page), because test mode
 * has no API that creates a captured payment. Two cases share an amount on purpose: the synthetic
 * benchmark never produces two settlements of the same amount, and real data
 * should show how ASSAY handles that.
 */
export interface SeedCase {
  readonly key: string;
  readonly amount_paise: number;
  /** Paise to refund once the link is paid; the full amount for a full refund. */
  readonly refund_paise: number | null;
}

export const SEED_CASES: readonly SeedCase[] = Object.freeze([
  { key: "plain", amount_paise: 49_900, refund_paise: null },
  { key: "same-amount-a", amount_paise: 129_900, refund_paise: null },
  { key: "same-amount-b", amount_paise: 129_900, refund_paise: null },
  { key: "full-refund", amount_paise: 79_900, refund_paise: 79_900 },
  { key: "partial-refund", amount_paise: 250_000, refund_paise: 30_000 },
]);

/** What the seed knows about one case, kept in `fixtures/razorpay-test/seed.json`. */
export interface SeedEntry {
  readonly key: string;
  readonly link_id: string;
  readonly order_id: string | null;
  readonly payment_id: string | null;
  readonly refund_id: string | null;
}

export interface SeedStep {
  readonly entries: readonly SeedEntry[];
  /** Links still to be paid, with the URL to open. Printed, never stored. */
  readonly unpaid: readonly { readonly key: string; readonly url: string }[];
}

interface Writer {
  readonly call: (method: "GET" | "POST", path: string, body?: unknown) => Promise<Record<string, unknown>>;
}

export function seedWriter(credentials: RazorpayTestCredentials, fetchFn: typeof globalThis.fetch = globalThis.fetch): Writer {
  const auth = `Basic ${Buffer.from(`${credentials.keyId}:${credentials.keySecret}`).toString("base64")}`;
  return {
    call: async (method, path, body) => {
      const response = await fetchFn(`${RAZORPAY_API_BASE}${path}`, {
        method,
        headers: { Authorization: auth, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok || json === null) {
        const code = (json?.["error"] as { code?: unknown } | undefined)?.code;
        throw new RazorpayError(`${method} ${path} answered HTTP ${String(response.status)}${typeof code === "string" ? ` (${code})` : ""}.`);
      }
      return json;
    },
  };
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/**
 * One idempotent pass: create the links that do not exist yet, then, for each
 * paid link, record its order and payment and make its refund once. Run it,
 * pay the printed links, run it again until nothing is unpaid.
 */
export async function seedStep(writer: Writer, previous: readonly SeedEntry[]): Promise<SeedStep> {
  const known = new Map(previous.map((e) => [e.key, e]));
  const entries: SeedEntry[] = [];
  const unpaid: { key: string; url: string }[] = [];
  for (const c of SEED_CASES) {
    let entry = known.get(c.key);
    let link: Record<string, unknown>;
    if (entry === undefined) {
      link = await writer.call("POST", "/payment_links", {
        amount: c.amount_paise,
        currency: "INR",
        accept_partial: false,
        description: `ASSAY test-mode case ${c.key}`,
        reference_id: `assay-${c.key}`,
      });
      entry = { key: c.key, link_id: String(link["id"]), order_id: null, payment_id: null, refund_id: null };
    } else {
      link = await writer.call("GET", `/payment_links/${entry.link_id}`);
    }
    const payment = Array.isArray(link["payments"])
      ? (link["payments"] as Record<string, unknown>[]).find((p) => p["status"] === "captured")
      : undefined;
    if (link["status"] !== "paid" || payment === undefined) {
      unpaid.push({ key: c.key, url: str(link["short_url"]) ?? `link ${entry.link_id}` });
      entries.push(entry);
      continue;
    }
    const paymentId = str(payment["payment_id"]);
    let refundId = entry.refund_id;
    if (c.refund_paise !== null && refundId === null && paymentId !== null) {
      // Look before refunding, so a pass that crashed after the refund never refunds twice.
      const existing = await writer.call("GET", `/payments/${paymentId}/refunds`);
      const items = Array.isArray(existing["items"]) ? (existing["items"] as Record<string, unknown>[]) : [];
      refundId = str(items[0]?.["id"]) ?? str((await writer.call("POST", `/payments/${paymentId}/refund`, { amount: c.refund_paise }))["id"]);
    }
    entries.push({ ...entry, order_id: str(link["order_id"]), payment_id: paymentId, refund_id: refundId });
  }
  return { entries, unpaid };
}
