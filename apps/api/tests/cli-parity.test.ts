import { resolve } from "node:path";

import { dispatch, memorySink } from "@assay/cli";
import { describe, expect, it } from "vitest";

import { createApp } from "../src/index.js";

/**
 * `assay run` and `POST /runs` are one run.
 *
 * Both execute `@assay/cli`'s composed pipeline under `PRODUCT_RUN_CONFIG`, and
 * the run id and ledger root are content-addressed from the observations and
 * that config. This suite is the check that they stay one run: a reviewer who
 * runs the CLI and then opens the web product must see the same root hash.
 */

interface Summary {
  readonly run_id: string;
  readonly summary: { readonly ledger_root_hash: string; readonly event_count: number };
}

const DATASETS = ["demo-500", "demo-close"] as const;

describe("the CLI and the API report the same run", () => {
  for (const dataset of DATASETS) {
    it(`${dataset}: same run_id, same ledger root, same event count`, async () => {
      const res = await createApp().request("/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dataset }),
      });
      expect(res.status).toBe(201);
      const api = (await res.json()) as Summary;

      const lines: string[] = [];
      const code = await dispatch({
        argv: ["run", "--dataset", resolve(import.meta.dirname, `../../../demo/${dataset}`)],
        env: {},
        out: (line) => lines.push(line),
        err: () => undefined,
        sink: memorySink(),
      });
      expect(code).toBe(0);
      const out = lines.join("\n");
      expect(out).toContain(`run_id              ${api.run_id}`);
      expect(out).toContain(`ledger_root_hash    ${api.summary.ledger_root_hash}`);
      expect(out).toContain(`event_count         ${String(api.summary.event_count)}`);
    });
  }
});
