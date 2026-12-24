/**
 * Every request the app makes to the ASSAY API goes through `apiFetch`.
 *
 * A normal build sends it to `/api`, which Vite proxies to `apps/api`. The
 * static build (`pnpm run demo:build`, the hosted demo) has no server: it
 * reads the answer `pnpm run web:snapshot` recorded from the real API, served
 * as files under the same `/api/runs` namespace, with the status and body the
 * API returned. Nothing in either build holds a key.
 */

/** Set by `vite.config.ts` from the build mode; absent outside a Vite build. */
declare const __ASSAY_STATIC__: boolean | undefined;
export const STATIC_DEMO = typeof __ASSAY_STATIC__ !== "undefined" && __ASSAY_STATIC__;

/** The recorded file for an API request, relative to `/api/runs`, or null when the snapshot never records it. */
export function snapshotPath(path: string, init?: RequestInit): string | null {
  const route = path.replace(/^\/api/, "").split("?")[0] ?? "";
  if (route === "/runs") {
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { dataset?: unknown };
    return typeof body.dataset === "string" ? `new/${encodeURIComponent(body.dataset)}` : null;
  }
  const run = /^\/runs\/([^/]+)(\/.*)?$/.exec(route);
  if (run === null) return null;
  const view = (run[2] ?? "/run").replace(/^\/controller\/start$/, "/controller");
  return `${run[1] ?? ""}${view}`;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A recorded file's contents, or null when the snapshot has no such file. */
export type SnapshotLoader = (file: string) => Promise<{ status: number; body: unknown } | null>;

/** The static demo's answer to an API request: the recorded status and body, or a JSON 404. */
export async function staticFetch(path: string, init: RequestInit | undefined, load: SnapshotLoader): Promise<Response> {
  const file = snapshotPath(path, init);
  const recorded = file === null ? null : await load(file);
  return recorded === null
    ? json(404, { error: "not_found", message: `The static demo has no recording for ${path}.` })
    : json(recorded.status, recorded.body);
}

// A host that falls back to index.html for unknown paths answers a missing
// file with 200 and HTML, so only a JSON answer counts as recorded.
const loadFromHost: SnapshotLoader = async (file) => {
  const res = await fetch(`/api/runs/${file}.json`);
  const recorded = res.ok && (res.headers.get("content-type") ?? "").includes("json");
  return recorded ? ((await res.json()) as { status: number; body: unknown }) : null;
};

export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return STATIC_DEMO ? staticFetch(path, init, loadFromHost) : fetch(path, init);
}
