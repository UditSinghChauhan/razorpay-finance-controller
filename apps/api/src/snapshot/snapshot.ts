import type { Hono } from "hono";

/**
 * The static demo's data: every answer the web app asks the API for, recorded
 * once from the real API, in process, with no explanation provider and no key.
 *
 * The hosted demo serves these files instead of a server, so its first minute
 * never waits on a sleeping host or a rate limit. Each file holds the status and
 * body the API returned, so an error the UI reads from a body (the explain
 * route's 503) is served exactly as the API would serve it.
 */

export interface Recorded {
  readonly status: number;
  readonly body: unknown;
}

/** Path under `/api/runs`, without `.json`, keyed as `apps/web`'s static fetch resolves it. */
export type Snapshot = ReadonlyMap<string, Recorded>;

const RUN_VIEWS = ["", "/close", "/investigation", "/exceptions", "/ledger/verify", "/controller"] as const;

const decisionIds = (value: unknown, into: Set<string>): Set<string> => {
  if (Array.isArray(value)) for (const v of value) decisionIds(v, into);
  else if (value !== null && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (key === "decision_id" && typeof v === "string") into.add(v);
      else decisionIds(v, into);
    }
  }
  return into;
};

/** Records every view of every dataset's offline run, and every decision those views name. */
export async function buildSnapshot(app: Hono, datasets: readonly string[]): Promise<Snapshot> {
  const files = new Map<string, Recorded>();
  const call = async (key: string, path: string, method = "GET", body?: unknown): Promise<Recorded> => {
    const res = await app.request(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    const recorded = { status: res.status, body: (await res.json()) as unknown };
    files.set(key, recorded);
    return recorded;
  };

  for (const dataset of datasets) {
    const started = await call(`new/${dataset}`, "/runs", "POST", { dataset, llm_provider: "offline" });
    if (started.status !== 201 && started.status !== 200) {
      throw new Error(`POST /runs for ${dataset} answered ${String(started.status)}`);
    }
    const runId = (started.body as { run_id: string }).run_id;
    const ids = new Set<string>();
    for (const view of RUN_VIEWS) {
      decisionIds((await call(`${runId}${view || "/run"}`, `/runs/${runId}${view}`)).body, ids);
    }
    for (const id of [...ids].sort()) {
      await call(`${runId}/decisions/${id}`, `/runs/${runId}/decisions/${id}`);
      await call(`${runId}/decisions/${id}/explain`, `/runs/${runId}/decisions/${id}/explain`, "POST");
    }
  }
  return files;
}
