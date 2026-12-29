import { fileURLToPath } from "node:url";

import { DEFAULT_MIN_INTERVAL_MS } from "../agent/record.js";
import { resolveProvider } from "../explain/config.js";
import { recordExplanations } from "./record.js";
import { EXPLAIN_RECORDING_DIR } from "./recording.js";

/**
 * `pnpm run explain:record`: one model's explanation of every decision the
 * hosted demo can open, kept in `fixtures/explain-recording/`. Reads the model
 * and key from `.env`; prints counts and the model id, never a key, a prompt
 * or an answer. `ASSAY_RECORD_INTERVAL_MS` sets the gap between calls.
 */

const out = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function main(): Promise<number> {
  if (process.argv[3] !== "record") {
    out("usage: assay-api explain record");
    return 2;
  }
  const resolved = resolveProvider(process.env);
  if (!resolved.ok) {
    out(`model: unavailable (${resolved.failure.code}). ${resolved.failure.message}`);
    return 2;
  }
  const live = resolved.provider;
  const interval = Number(process.env["ASSAY_RECORD_INTERVAL_MS"] ?? DEFAULT_MIN_INTERVAL_MS);
  const minIntervalMs = Number.isSafeInteger(interval) && interval >= 0 ? interval : DEFAULT_MIN_INTERVAL_MS;
  out(`model: ${live.id} / ${live.modelId}; at most one call every ${String(minIntervalMs / 1000)} s`);

  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const result = await recordExplanations({ root, live, minIntervalMs });
  if (!result.ok) {
    out(result.conflict);
    return 2;
  }
  out(
    `${String(result.total)} explanations in the demo; ${String(result.total - result.pending)} were already ` +
      `kept; asked for ${String(result.pending)}, kept ${String(result.kept)}.`,
  );
  if (result.missing === 0) {
    out(`complete. Commit ${EXPLAIN_RECORDING_DIR}/ and run pnpm run demo:build to see them.`);
    return 0;
  }
  const codes = new Map<string, number>();
  for (const f of live.failures) codes.set(f.code, (codes.get(f.code) ?? 0) + 1);
  out(
    `incomplete: ${String(result.missing)} still have no answer (` +
      [...codes].map(([code, n]) => `${code} x${String(n)}`).join(", ") +
      "). Run the same command again later; it asks only for those.",
  );
  return 1;
}

process.exitCode = await main();
