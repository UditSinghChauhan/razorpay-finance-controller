import { describe, expect, it } from "vitest";

import {
  RAZORPAY_API_BASE,
  RazorpayError,
  projectOrder,
  projectPayment,
  projectRefund,
  razorpayReader,
  testCredentialsFrom,
} from "../src/razorpay/client.js";

// Razorpay's documented sample responses (docs: orders/fetch-payments, orders/entity,
// refunds/fetch-with-id), copied as published. The order sample is from the US docs
// and is in USD; it is restated in INR, the one currency ASSAY models.
const PAYMENT = {
  id: "pay_N8FVRD1DzYzBh1", entity: "payment", amount: 100, currency: "INR", status: "captured",
  order_id: "order_N8FRN5zTm5S3wx", invoice_id: null, international: false, method: "upi",
  amount_refunded: 0, refund_status: null, captured: true, description: null, card_id: null,
  bank: null, wallet: null, vpa: "success@razorpay", email: "void@razorpay.com",
  contact: "+919999999999", notes: { notes_key_1: "Tea, Earl Grey, Hot" }, fee: 2, tax: 0,
  error_code: null, error_description: null, error_source: null, error_step: null,
  error_reason: null, acquirer_data: { rrn: "267567962619" }, created_at: 1701688721,
  upi: { vpa: "success@razorpay" },
};
const ORDER = {
  id: "order_DaZlswtdcn9UNV", entity: "order", amount: 50000, amount_paid: 0, amount_due: 50000,
  currency: "INR", receipt: "Receipt #20", status: "created", attempts: 0,
  notes: { key1: "value1" }, created_at: 1572502745,
};
const REFUND = {
  id: "rfnd_DfjjhJC6eDvUAi", entity: "refund", amount: 6000, currency: "INR",
  payment_id: "pay_EpkFDYRirena0f", notes: { comment: "Issuing an instant refund" }, receipt: null,
  acquirer_data: { arn: "10000000000000" }, created_at: 1589521675, batch_id: null,
  status: "processed", speed_processed: "optimum", speed_requested: "optimum",
};
const CREDENTIALS = { keyId: "rzp_test_abc", keySecret: "s3cret" };

function stubFetch(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const route = routes[String(url).slice(RAZORPAY_API_BASE.length)];
    if (route === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("test credentials", () => {
  it("accepts a test key pair", () => {
    expect(testCredentialsFrom({ RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "y" })).toEqual({ keyId: "rzp_test_x", keySecret: "y" });
  });

  it("refuses a live key before any request", () => {
    expect(() => testCredentialsFrom({ RAZORPAY_KEY_ID: "rzp_live_x", RAZORPAY_KEY_SECRET: "y" })).toThrow(/test-mode key/);
  });

  it("refuses a missing secret", () => {
    expect(() => testCredentialsFrom({ RAZORPAY_KEY_ID: "rzp_test_x" })).toThrow(/must both be set/);
  });
});

describe("projection onto ASSAY's schemas", () => {
  it("keeps a payment's declared fields and drops free text and personal data", () => {
    const payment = projectPayment(PAYMENT);
    expect(payment).toEqual({
      id: "pay_N8FVRD1DzYzBh1", entity: "payment", amount: 100, currency: "INR", status: "captured",
      order_id: "order_N8FRN5zTm5S3wx", method: "upi", captured: true, amount_refunded: 0, created_at: 1701688721,
    });
    expect(JSON.stringify(payment)).not.toMatch(/razorpay\.com|\+91|Earl Grey/);
  });

  it("drops an order's receipt, which ASSAY keeps out of structured records", () => {
    expect(projectOrder(ORDER)).not.toHaveProperty("receipt");
  });

  it("names the field when a response does not fit", () => {
    expect(() => projectPayment({ ...PAYMENT, method: "paylater" })).toThrow(/field "method"/);
    expect(() => projectOrder({ ...ORDER, currency: "USD" })).toThrow(/field "currency"/);
  });

  // DATA_MODEL.md §4 says `optimum` is a value of speed_requested only, never of
  // speed_processed. Razorpay's own published refund sample disagrees. Until a
  // recorded test-mode refund settles which is right, the projection refuses
  // rather than guesses.
  it("refuses the published refund sample's speed_processed: optimum", () => {
    expect(() => projectRefund(REFUND)).toThrow(/field "speed_processed"/);
    expect(projectRefund({ ...REFUND, speed_processed: "normal" }).payment_id).toBe("pay_EpkFDYRirena0f");
  });
});

describe("the reader", () => {
  it("makes one authenticated GET per read, to the fixed host", async () => {
    const { fetch, calls } = stubFetch({ "/payments/pay_N8FVRD1DzYzBh1": { body: PAYMENT } });
    const payment = await razorpayReader({ credentials: CREDENTIALS, fetch }).payment("pay_N8FVRD1DzYzBh1");
    expect(payment.status).toBe("captured");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.razorpay.com/v1/payments/pay_N8FVRD1DzYzBh1");
    expect(calls[0]?.init?.method).toBe("GET");
    expect((calls[0]?.init?.headers as Record<string, string>)["Authorization"]).toBe(
      `Basic ${Buffer.from("rzp_test_abc:s3cret").toString("base64")}`,
    );
  });

  it("projects every payment of an order", async () => {
    const { fetch } = stubFetch({
      "/orders/order_N8FRN5zTm5S3wx/payments": { body: { entity: "collection", count: 1, items: [PAYMENT] } },
    });
    const payments = await razorpayReader({ credentials: CREDENTIALS, fetch }).orderPayments("order_N8FRN5zTm5S3wx");
    expect(payments.map((p) => p.id)).toEqual(["pay_N8FVRD1DzYzBh1"]);
  });

  it("refuses an id outside the grammar before any request, so no path can be steered", async () => {
    const { fetch, calls } = stubFetch({});
    const reader = razorpayReader({ credentials: CREDENTIALS, fetch });
    await expect(reader.payment("../orders/order_N8FRN5zTm5S3wx")).rejects.toThrow(RazorpayError);
    await expect(reader.order("pay_N8FVRD1DzYzBh1")).rejects.toThrow(/order_ id/);
    expect(calls).toHaveLength(0);
  });

  it("reports Razorpay's error code without echoing the body or the key", async () => {
    const { fetch } = stubFetch({
      "/refunds/rfnd_DfjjhJC6eDvUAi": { status: 401, body: { error: { code: "BAD_REQUEST_ERROR", description: "auth" } } },
    });
    const error = await razorpayReader({ credentials: CREDENTIALS, fetch }).refund("rfnd_DfjjhJC6eDvUAi").catch((e: unknown) => e);
    expect(String(error)).toMatch(/HTTP 401 \(BAD_REQUEST_ERROR\)/);
    expect(String(error)).not.toMatch(/s3cret|rzp_test_abc/);
  });
});

describe("the seed", () => {
  function fakeRazorpay(paid: ReadonlySet<string>) {
    const calls: string[] = [];
    let n = 0;
    const links = new Map<string, number>();
    const fetch = (async (url: string | URL, init?: RequestInit) => {
      const path = String(url).slice(RAZORPAY_API_BASE.length);
      calls.push(`${init?.method ?? "GET"} ${path}`);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (init?.method === "POST" && path === "/payment_links") {
        const id = `plink_${String(++n).padStart(14, "0")}`;
        links.set(id, (JSON.parse(String(init.body)) as { amount: number }).amount);
        return json({ id, short_url: `https://rzp.io/i/${id}`, status: "created", payments: null });
      }
      const link = /^\/payment_links\/(plink_\d+)$/.exec(path)?.[1];
      if (link !== undefined) {
        const suffix = link.slice(-4);
        return paid.has(link)
          ? json({ id: link, status: "paid", order_id: `order_00000000${suffix}AA`, payments: [{ payment_id: `pay_000000000${suffix}A`, status: "captured" }] })
          : json({ id: link, status: "created", short_url: `https://rzp.io/i/${link}`, payments: null });
      }
      if (/\/refunds$/.test(path)) return json({ entity: "collection", count: 0, items: [] });
      if (/\/refund$/.test(path)) return json({ id: `rfnd_${String(++n).padStart(14, "0")}` });
      return new Response("{}", { status: 404 });
    }) as typeof globalThis.fetch;
    return { fetch, calls };
  }

  it("creates every link once, then records paid ones and refunds each once", async () => {
    const { seedStep, seedWriter, SEED_CASES } = await import("../src/razorpay/seed.js");
    const first = fakeRazorpay(new Set());
    const step1 = await seedStep(seedWriter(CREDENTIALS, first.fetch), []);
    expect(step1.unpaid).toHaveLength(SEED_CASES.length);
    expect(first.calls.filter((c) => c === "POST /payment_links")).toHaveLength(SEED_CASES.length);

    const allPaid = new Set(step1.entries.map((e) => e.link_id));
    const second = fakeRazorpay(allPaid);
    const step2 = await seedStep(seedWriter(CREDENTIALS, second.fetch), step1.entries);
    expect(step2.unpaid).toEqual([]);
    expect(second.calls.some((c) => c === "POST /payment_links")).toBe(false);
    const refunds = second.calls.filter((c) => c.startsWith("POST") && c.endsWith("/refund"));
    expect(refunds).toHaveLength(SEED_CASES.filter((c) => c.refund_paise !== null).length);

    const third = fakeRazorpay(allPaid);
    await seedStep(seedWriter(CREDENTIALS, third.fetch), step2.entries);
    expect(third.calls.some((c) => c.startsWith("POST"))).toBe(false);
  });
});

describe("the snapshot", () => {
  it("records orders, every payment on them and the refunds, sorted and deduplicated", async () => {
    const { recordSnapshot, parseSnapshot } = await import("../src/razorpay/snapshot.js");
    const order = projectOrder(ORDER);
    const payment = { ...projectPayment(PAYMENT), order_id: order.id };
    const refund = { ...projectRefund({ ...REFUND, speed_processed: "normal" }), payment_id: payment.id };
    const reader = {
      order: async () => order,
      orderPayments: async () => [payment],
      payment: async () => payment,
      refund: async () => refund,
    };
    const entry = { key: "k", link_id: "plink_x", order_id: order.id, payment_id: payment.id, refund_id: refund.id };
    const snapshot = await recordSnapshot(reader, [entry, entry]);
    expect(snapshot).toEqual({ orders: [order], payments: [payment], refunds: [refund] });
    expect(parseSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(() => parseSnapshot({ ...snapshot, orders: [] })).toThrow(/names an order it does not hold/);
  });
});

// The committed recording: real test-mode objects, read once through the reader.
describe("the committed test-mode recording", () => {
  it("parses strictly, links up, and matches every seed case's amounts", async () => {
    const { readFileSync } = await import("node:fs");
    const { loadSnapshot, RAZORPAY_FIXTURE_DIR } = await import("../src/razorpay/snapshot.js");
    const { SEED_CASES } = await import("../src/razorpay/seed.js");
    const root = new URL(`../../../${RAZORPAY_FIXTURE_DIR}/`, import.meta.url);
    const snapshot = loadSnapshot(new URL("snapshot.json", root).pathname);
    if (snapshot === null) throw new Error("snapshot.json is missing");
    const seed = JSON.parse(readFileSync(new URL("seed.json", root), "utf8")) as {
      key: string; order_id: string; payment_id: string; refund_id: string | null;
    }[];
    expect(seed.map((e) => e.key)).toEqual(SEED_CASES.map((c) => c.key));
    for (const c of SEED_CASES) {
      const e = seed.find((s) => s.key === c.key);
      const order = snapshot.orders.find((o) => o.id === e?.order_id);
      const payment = snapshot.payments.find((p) => p.id === e?.payment_id);
      expect(order).toMatchObject({ amount: c.amount_paise, amount_paid: c.amount_paise, status: "paid" });
      expect(payment).toMatchObject({ order_id: order?.id, amount: c.amount_paise, captured: true, amount_refunded: c.refund_paise ?? 0 });
      const refund = snapshot.refunds.find((r) => r.id === e?.refund_id);
      if (c.refund_paise === null) expect(e?.refund_id).toBeNull();
      else expect(refund).toMatchObject({ payment_id: payment?.id, amount: c.refund_paise, status: "processed" });
    }
    // Razorpay keeps a partly refunded payment "captured" and marks a fully refunded one "refunded".
    expect(snapshot.payments.map((p) => p.status).sort()).toEqual(["captured", "captured", "captured", "captured", "refunded"]);
  });
});

// demo/demo-razorpay, rebuilt from the recording by `pnpm run razorpay:demo`.
describe("the demo-razorpay dataset", () => {
  const load = async () => {
    const { readFileSync } = await import("node:fs");
    const { loadSnapshot, RAZORPAY_FIXTURE_DIR } = await import("../src/razorpay/snapshot.js");
    const { DEMO_RAZORPAY_FILE, demoJsonl, demoObservations } = await import("../src/razorpay/demo.js");
    const root = new URL("../../../", import.meta.url);
    const snapshot = loadSnapshot(new URL(`${RAZORPAY_FIXTURE_DIR}/snapshot.json`, root).pathname);
    if (snapshot === null) throw new Error("snapshot.json is missing");
    const seed = JSON.parse(readFileSync(new URL(`${RAZORPAY_FIXTURE_DIR}/seed.json`, root), "utf8")) as Parameters<
      typeof demoObservations
    >[1];
    const committed = readFileSync(new URL(DEMO_RAZORPAY_FILE, root), "utf8");
    return { snapshot, seed, committed, built: demoObservations(snapshot, seed), demoJsonl };
  };

  it("is exactly what the builder makes from the committed recording", async () => {
    const { committed, built, demoJsonl } = await load();
    expect(committed).toBe(demoJsonl(built));
  });

  it("carries every recorded order, payment and refund unchanged", async () => {
    const { snapshot, built } = await load();
    const payloads = (kind: string) => built.filter((o) => o.kind === kind).map((o) => o.payload);
    expect(payloads("order")).toEqual(snapshot.orders);
    expect(payloads("payment")).toEqual(snapshot.payments);
    expect(payloads("refund")).toEqual(snapshot.refunds);
  });

  it("settles each payment and refund once, and nets every settlement to its bank credit", async () => {
    const { snapshot, built } = await load();
    const recon = built.flatMap((o) => (o.kind === "recon_line" ? [o.payload] : []));
    expect(recon.map((r) => r.entity_id).sort()).toEqual(
      [...snapshot.payments.map((p) => p.id), ...snapshot.refunds.map((r) => r.id)].sort(),
    );
    const bank = new Map(built.flatMap((o) => (o.kind === "bank_line" ? [[o.payload.bank_line_id.slice(4), o.payload]] : [])));
    for (const o of built) {
      if (o.kind !== "settlement") continue;
      const rows = recon.filter((r) => r.settlement_id === o.payload.id);
      expect(o.payload.amount).toBe(rows.reduce((n, r) => n + r.credit - r.debit, 0));
      expect(bank.get(o.payload.id.slice(5))?.amount).toBe(o.payload.amount);
    }
    // The two ₹1,299 batches land as equal credits that name no reference.
    const unreferenced = [...bank.values()].filter((b) => b.bank_ref === null);
    expect(unreferenced.map((b) => b.amount)).toEqual([126_834, 126_834]);
  });
});

