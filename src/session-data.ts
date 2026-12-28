import { unflatten } from "devalue";

export const SESSION_KEY_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseSessionMap(raw: string): Map<unknown, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "number" && !Array.isArray(parsed)) {
    return null;
  }
  let value: unknown;
  try {
    value = unflatten(parsed, { URL: (href: string) => new URL(href) });
  } catch {
    return null;
  }
  if (!(value instanceof Map) || value.size === 0) {
    return null;
  }
  return value;
}

export function getSessionUserIds(session: Map<unknown, unknown>): string[] {
  const ids = new Set<string>();
  const direct = session.get("userId");
  if (typeof direct === "string" && direct.length > 0) {
    ids.add(direct);
  } else if (
    isRecord(direct) &&
    typeof direct.data === "string" &&
    direct.data.length > 0
  ) {
    ids.add(direct.data);
  }
  for (const value of session.values()) {
    if (
      isRecord(value) &&
      typeof value.userId === "string" &&
      value.userId.length > 0
    ) {
      ids.add(value.userId);
    }
  }
  return [...ids];
}
