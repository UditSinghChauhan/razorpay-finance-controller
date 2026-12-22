/**
 * Field readers for the JSON artifacts `apps/cli` loads without a schema
 * package (ground truth, oracle labels, gate inputs). Each throws a
 * `TypeError` naming the record and field, so a malformed artifact fails at
 * the line that read it.
 */

export function asObject(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${where}: expected a JSON object.`);
  }
  return value as Record<string, unknown>;
}

export function arrayField(record: Record<string, unknown>, field: string, where: string): unknown[] {
  const value = record[field];
  if (!Array.isArray(value)) throw new TypeError(`${where}: ${field} must be an array.`);
  return value;
}

export function stringField(record: Record<string, unknown>, field: string, where: string): string {
  const value = record[field];
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`${where}: ${field} must be a non-empty string.`);
  }
  return value;
}

/** `DECISION_BRIEF.md §L.1` rule 1 admits no floating point, JSON included. */
export function integerField(record: Record<string, unknown>, field: string, where: string): number {
  const value = record[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError(`${where}: ${field} must be a safe integer, not floating point.`);
  }
  return value;
}
