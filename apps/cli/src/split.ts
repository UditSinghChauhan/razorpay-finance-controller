import { blockOf, type Split } from "@assay/generator";

import { UsageError } from "./errors.js";

/** `--split`, which must name one of `PREREGISTRATION.md §6.1`'s three splits. */
export function readSplit(raw: string): Split {
  if (raw === "train" || raw === "dev" || raw === "test") return raw;
  throw new UsageError(`--split must be train, dev or test; received ${JSON.stringify(raw)}.`);
}

/**
 * A seed outside `§6.1`'s block for its split is refused, never renamed:
 * `blockOf` is the split table's only reader and the table is frozen.
 */
export function checkSeed(seed: number, split: Split): void {
  const block = blockOf(seed);
  if (block === null) {
    throw new UsageError(`seed ${String(seed)} appears in no row of PREREGISTRATION.md §6.1's split table.`);
  }
  if (block.split !== split) {
    throw new UsageError(
      `PREREGISTRATION.md §6.1 assigns seed ${String(seed)} to the ${block.split} split, not ` +
        `${split}. The split table is frozen and is not overridden from the command line.`,
    );
  }
}
