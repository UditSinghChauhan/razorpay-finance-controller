import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createApp } from "../app.js";
import { DEMO_DATASET_IDS } from "../datasets.js";
import { buildSnapshot } from "./snapshot.js";

/**
 * `pnpm run web:snapshot` rewrites `apps/web/public/api/runs/` from the API, in
 * process. No key is read: the explanation provider is unset here, so every
 * explanation is the API's own no-provider answer and nothing leaves the machine.
 */

export const SNAPSHOT_DIR = "apps/web/public/api/runs";

for (const key of ["ASSAY_EXPLAIN_PROVIDER", "GEMINI_API_KEY", "ANTHROPIC_API_KEY"]) delete process.env[key];

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const dir = join(root, SNAPSHOT_DIR);
const files = await buildSnapshot(createApp(), DEMO_DATASET_IDS);
rmSync(dir, { recursive: true, force: true });
for (const [key, recorded] of files) {
  const path = join(dir, `${key}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(recorded)}\n`);
}
process.stdout.write(`wrote ${String(files.size)} files to ${SNAPSHOT_DIR}\n`);
