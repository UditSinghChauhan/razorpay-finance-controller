import { describe, expect, it } from "vitest";

import { createApp } from "../apps/api/src/app.js";
import { DEMO_DATASET_IDS } from "../apps/api/src/datasets.js";
import { buildSnapshot, type Recorded } from "../apps/api/src/snapshot/snapshot.js";
import { snapshotPath, staticFetch } from "../apps/web/src/lib/http.js";

/**
 * The hosted demo serves `pnpm run web:snapshot`'s files instead of a server.
 * This records them from the real API and drives the web app's static fetch
 * layer over them with the paths `apps/web/src/hooks/useAssayApi.ts` requests,
 * so a request the UI makes that the snapshot never recorded fails here, not on
 * the hosted page.
 */

for (const key of ["ASSAY_EXPLAIN_PROVIDER", "GEMINI_API_KEY", "ANTHROPIC_API_KEY"]) delete process.env[key];
const files = await buildSnapshot(createApp(), DEMO_DATASET_IDS);
const load = (file: string): Promise<Recorded | null> => Promise.resolve(files.get(file) ?? null);
const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> => {
  const res = await staticFetch(path, init, load);
  return { status: res.status, body: (await res.json()) as unknown };
};
const post = (body?: unknown): RequestInit => ({
  method: "POST",
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe("the static demo", () => {
  it.each(DEMO_DATASET_IDS)("serves every view and decision of %s that the UI asks for", async (dataset) => {
    const started = await ask("/api/runs", post({ dataset, llm_provider: "offline" }));
    expect(started.status).toBe(201);
    const runId = (started.body as { run_id: string }).run_id;
    const base = `/api/runs/${encodeURIComponent(runId)}`;

    for (const view of ["", "/close", "/investigation", "/ledger/verify", "/controller"]) {
      expect((await ask(`${base}${view}`)).status, view || "run").toBe(200);
    }
    expect((await ask(`${base}/controller/start`, post())).body).toStrictEqual((await ask(`${base}/controller`)).body);

    const exceptions = (await ask(`${base}/exceptions`)).body as { items: { decision_id: string }[] };
    for (const { decision_id: id } of exceptions.items) {
      expect((await ask(`/api/runs/${runId}/decisions/${id}`)).status).toBe(200);
      // No provider is configured: the API's own 503 and its deterministic fallback.
      const explained = await ask(`/api/runs/${runId}/decisions/${id}/explain`, post({ audience: "analyst" }));
      expect(explained.status).toBe(503);
      expect((explained.body as { fallback: { generated_by: string } }).fallback.generated_by).toBe("assay-deterministic");
    }
  });

  it("answers anything it never recorded with a JSON 404", async () => {
    expect(snapshotPath("/api/health")).toBeNull();
    const missing = await ask("/api/runs/run_unknown/close");
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ error: "not_found" });
  });

  it("holds no key or credential", () => {
    const text = JSON.stringify([...files.values()]);
    expect(text).not.toMatch(/rzp_(test|live)_[A-Za-z0-9]|AIza[0-9A-Za-z_-]{20}|sk-ant-|key_secret/);
  });
});
