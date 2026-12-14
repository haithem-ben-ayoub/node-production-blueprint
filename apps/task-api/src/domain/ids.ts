const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Identifiers are UUIDs; checking the shape first turns a malformed id into a plain "not found". */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
