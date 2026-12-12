import { UntrustedTextSchema } from "@assay/domain/untrusted-text";

import { dirname, exists, join } from "../fs/io.js";
import { decodeJsonl } from "./jsonl.js";

/**
 * Bank narrations from the `untrusted_text.jsonl` that `S0` writes beside an
 * `observations.jsonl` (`DATA_MODEL.md §10`), keyed by `obs_id`.
 *
 * `null` when the dataset has no quarantine file, so a dataset without one runs
 * exactly as before. The text is returned raw: only `R1` reads it, through the
 * adjudicator's envelope (`ARCHITECTURE.md §4` boundary 1).
 */
export function loadNarrations(observationsPath: string): ReadonlyMap<string, string> | null {
  const path = join(dirname(observationsPath), "untrusted_text.jsonl");
  if (!exists({ path, zone: "AGENT" })) return null;
  const rows = decodeJsonl({ path, zone: "AGENT" }, UntrustedTextSchema);
  return new Map(rows.filter((r) => r.field === "narration").map((r) => [r.obs_id, r.raw]));
}
