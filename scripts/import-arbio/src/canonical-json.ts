/**
 * Canonical JSON serialization helpers.
 * Recursively sorts plain-object keys so repeated runs are guaranteed byte-identical.
 */

export function canonicalize<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => canonicalize(item)) as T;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(record).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const key of keys) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted as T;
  }
  return value;
}

export function toCanonicalJson(value: unknown): string {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}
