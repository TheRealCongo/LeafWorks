import { nanoid } from 'nanoid'

/** A new id with an optional prefix, e.g. newId('b_') -> "b_V1StGXR8_Z5j". */
export function newId(prefix = ''): string {
  return prefix + nanoid(12)
}

/** The current time as an ISO 8601 string. */
export function nowIso(): string {
  return new Date().toISOString()
}
