import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { razorpayReader, testCredentialsFrom } from "./client.js";
import { seedStep, seedWriter, type SeedEntry } from "./seed.js";
import { RAZORPAY_FIXTURE_DIR, recordSnapshot } from "./snapshot.js";

/**
 * `pnpm run razorpay:seed` and `pnpm run razorpay:record`, run by the owner
 * with test keys in `.env`. Output is ids, counts and the links to pay; no key
 * and no response body is printed.
 */

const DIR = join(fileURLToPath(new URL("../../../../", import.meta.url)), RAZORPAY_FIXTURE_DIR);
const SEED = join(DIR, "seed.json");
const SNAPSHOT = join(DIR, "snapshot.json");
const out = (line: string): void => void process.stdout.write(`${line}\n`);
const write = (path: string, value: unknown): void => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const readSeed = (): SeedEntry[] => (existsSync(SEED) ? (JSON.parse(readFileSync(SEED, "utf8")) as SeedEntry[]) : []);

const command = process.argv[3];
try {
  const credentials = testCredentialsFrom(process.env);
  if (command === "seed") {
    const step = await seedStep(seedWriter(credentials), readSeed());
    write(SEED, step.entries);
    const done = step.entries.length - step.unpaid.length;
    out(`${String(done)} of ${String(step.entries.length)} cases paid; ids in ${RAZORPAY_FIXTURE_DIR}/seed.json`);
    for (const u of step.unpaid) out(`pay ${u.key}: ${u.url}  (Netbanking, then Success on the demo bank page)`);
    out(step.unpaid.length === 0 ? "next: pnpm run razorpay:record" : "then run pnpm run razorpay:seed again");
  } else if (command === "record") {
    const snapshot = await recordSnapshot(razorpayReader({ credentials }), readSeed());
    write(SNAPSHOT, snapshot);
    out(`recorded ${String(snapshot.orders.length)} orders, ${String(snapshot.payments.length)} payments, ${String(snapshot.refunds.length)} refunds to ${RAZORPAY_FIXTURE_DIR}/snapshot.json`);
  } else {
    out("usage: assay-api razorpay seed|record");
    process.exitCode = 2;
  }
} catch (error) {
  out(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
