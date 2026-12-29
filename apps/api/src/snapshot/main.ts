import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createApp } from "../app.js";
import { DEMO_DATASET_IDS } from "../datasets.js";
import { EXPLAIN_RECORDING_DIR, recordedExplainer } from "../recorded-explanations/recording.js";
import { buildSnapshot } from "./snapshot.js";

/**
 * `pnpm run web:snapshot` rewrites `apps/web/public/api/runs/` from the API, in
 * process. No key is read and nothing leaves the machine: explanations are
 * replayed from `fixtures/explain-recording/` when one is committed, and are
 * otherwise the API's own no-provider answer.
 */

export const SNAPSHOT_DIR = "apps/web/public/api/runs";

for (const key of ["ASSAY_EXPLAIN_PROVIDER", "GEMINI_API_KEY", "ANTHROPIC_API_KEY"]) delete process.env[key];

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const dir = join(root, SNAPSHOT_DIR);
const recorded = recordedExplainer(root);
const files = await buildSnapshot(
  createApp(recorded.status === "ready" ? { explainProvider: recorded.provider } : {}),
  DEMO_DATASET_IDS,
);
rmSync(dir, { recursive: true, force: true });
for (const [key, file] of files) {
  const path = join(dir, `${key}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file)}\n`);
}
process.stdout.write(`wrote ${String(files.size)} files to ${SNAPSHOT_DIR}\n`);
process.stdout.write(
  recorded.status === "ready"
    ? `explanations: ${String(recorded.answers)} recorded answers from ${recorded.modelId}, replayed with no key\n`
    : recorded.status === "stale"
      ? `explanations: ${EXPLAIN_RECORDING_DIR} was recorded on older prompt text, so none are shown; run pnpm run explain:record\n`
      : "explanations: none recorded, so the demo shows ASSAY's own summary\n",
);
