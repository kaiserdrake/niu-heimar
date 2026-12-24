// Small strict validators. A check returns a list of problems; empty means valid.

import { isDisplayText, UNSAFE_TEXT } from '../shared.js';
import { LIMITS } from './limits.js';

export type Check = (value: unknown, path: string) => string[];

const ok: string[] = [];
const fail = (path: string, message: string) => [(path || 'value') + ': ' + message];
const encoder = new TextEncoder();
export const utf8Bytes = (value: string) => encoder.encode(value).length;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const isBlob = (value: unknown): value is Blob => typeof Blob !== 'undefined' && value instanceof Blob;

/** An object with exactly these fields. Optional fields may be absent or `undefined`. */
export function object(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  return (value, path) => {
    if (!isPlainObject(value)) return fail(path, 'expected an object');
    const errors: string[] = [];
    const at = (key: string) => (path ? path + '.' : '') + key;
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) errors.push(...fail(at(key), 'unknown field'));
    }
    for (const [key, check] of Object.entries(required)) errors.push(...check(value[key], at(key)));
    for (const [key, check] of Object.entries(optional)) {
      if (value[key] !== undefined) errors.push(...check(value[key], at(key)));
    }
    return errors;
  };
}

export function array(item: Check, max: number): Check {
  return (value, path) => {
    if (!Array.isArray(value)) return fail(path, 'expected an array');
    if (value.length > max) return fail(path, 'more than ' + max + ' items');
    return value.flatMap((entry, i) => item(entry, `${path}[${i}]`));
  };
}

export const bool: Check = (value, path) => typeof value === 'boolean' ? ok : fail(path, 'expected a boolean');

export function number(min: number, max: number): Check {
  return (value, path) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? ok : fail(path, `expected a number from ${min} to ${max}`);
}

export function literal(...values: readonly (string | number)[]): Check {
  return (value, path) => values.includes(value as string) ? ok : fail(path, 'expected one of ' + values.join(', '));
}

export function match(pattern: RegExp, max: number): Check {
  return (value, path) => typeof value === 'string' && value.length <= max && pattern.test(value)
    ? ok : fail(path, 'invalid text');
}

/** One line shown in 9hub's own UI. */
export function display(max: number): Check {
  return (value, path) => isDisplayText(value, max) ? ok : fail(path, `expected 1 to ${max} characters on one line`);
}

/** One line that may be empty. */
export function line(max: number): Check {
  return (value, path) => typeof value === 'string' && value.length <= max && !UNSAFE_TEXT.test(value)
    ? ok : fail(path, `expected up to ${max} characters on one line`);
}

/** Multi-line text, limited in bytes. Tabs and line breaks only; no other control characters. */
export function text(maxBytes: number, { empty = true } = {}): Check {
  return (value, path) => {
    if (typeof value !== 'string') return fail(path, 'expected text');
    if (value.length > maxBytes || utf8Bytes(value) > maxBytes) return fail(path, 'too large');
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202d\u202e\u2066-\u2069]/.test(value))
      return fail(path, 'contains control characters');
    return empty || value.trim() ? ok : fail(path, 'is empty');
  };
}

/** Host-facing identifiers chosen by a plugin or by 9hub. */
export const identifier: Check = match(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 128);

export function blob(maxBytes: number): Check {
  return (value, path) => {
    if (!isBlob(value)) return fail(path, 'expected a Blob');
    return value.size <= maxBytes ? ok : fail(path, 'too large');
  };
}

export interface PayloadSize {
  jsonBytes: number;
  blobBytes: number;
}

/**
 * Walks a structured-clone value and stops at the first limit. Accepts only plain objects,
 * arrays, strings, finite numbers, booleans, null and, when allowed, Blobs.
 */
export function measurePayload(
  value: unknown,
  limits: { jsonBytes: number; blobBytes?: number },
): PayloadSize | { error: string } {
  const size = { jsonBytes: 0, blobBytes: 0 };
  let nodes = 0;
  function add(bytes: number) {
    size.jsonBytes += bytes;
    return size.jsonBytes > limits.jsonBytes ? 'too large' : null;
  }
  function visit(entry: unknown, depth: number): string | null {
    if (++nodes > LIMITS.payloadNodes || depth > LIMITS.payloadDepth) return 'too complex';
    if (entry === null || entry === undefined || typeof entry === 'boolean') return add(5);
    if (typeof entry === 'number') return Number.isFinite(entry) ? add(String(entry).length) : 'not a finite number';
    if (typeof entry === 'string') return entry.length > limits.jsonBytes ? 'too large' : add(utf8Bytes(entry) + 2);
    if (isBlob(entry)) {
      if (limits.blobBytes === undefined) return 'Blob not allowed';
      size.blobBytes += entry.size;
      return size.blobBytes > limits.blobBytes ? 'too large' : null;
    }
    if (Array.isArray(entry)) {
      if (entry.length > LIMITS.payloadNodes) return 'too complex';
      for (const item of entry) {
        const error = add(1) ?? visit(item, depth + 1);
        if (error) return error;
      }
      return null;
    }
    if (!isPlainObject(entry)) return 'unsupported value';
    for (const key of Object.keys(entry)) {
      if (key === '__proto__') return 'unsupported key';
      const error = add(utf8Bytes(key) + 3) ?? visit(entry[key], depth + 1);
      if (error) return error;
    }
    return null;
  }
  const error = visit(value, 0);
  return error ? { error } : size;
}

export function json(maxBytes: number): Check {
  return (value, path) => {
    if (value === undefined) return fail(path, 'is required');
    const size = measurePayload(value, { jsonBytes: maxBytes });
    return 'error' in size ? fail(path, size.error) : ok;
  };
}

export function payload(maxJsonBytes: number, maxBlobBytes: number = LIMITS.blobBytes): Check {
  return (value, path) => {
    const size = measurePayload(value, { jsonBytes: maxJsonBytes, blobBytes: maxBlobBytes });
    return 'error' in size ? fail(path, size.error) : ok;
  };
}
