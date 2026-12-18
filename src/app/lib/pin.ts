import { BASE64URL, utf8 } from '../../shared/encoding';

export const PIN_LENGTH = 4;

const ITERATIONS = 200_000;
const FREE_MISSES = 4;
const WAIT_MS = 30_000;

export interface PinHash {
  salt: string;
  hash: string;
}

/** Wrong PINs in a row, and until when no other may be tried. */
export interface Misses {
  misses: number;
  waitUntil: number;
}

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', utf8(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPin(pin: string): Promise<PinHash> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: salt.toBase64(BASE64URL), hash: (await derive(pin, salt)).toBase64(BASE64URL) };
}

export async function isPin(pin: string, { salt, hash }: PinHash): Promise<boolean> {
  const derived = await derive(pin, Uint8Array.fromBase64(salt, BASE64URL));
  const expected = Uint8Array.fromBase64(hash, BASE64URL);
  let difference = derived.length ^ expected.length;
  for (const [index, byte] of derived.entries()) difference |= byte ^ (expected[index] ?? 0);
  return difference === 0;
}

/** Whether the app locks on showing again after `hiddenFor` milliseconds away; null is a launch, and a negative time
 * means the clock went back, so how long it was away is unknown. */
export function locksAfter(hiddenFor: number | null, after: number): boolean {
  return hiddenFor === null || hiddenFor < 0 || hiddenFor >= after;
}

/** The fifth wrong PIN in a row, and every one after it, makes the next wait. */
export function missed({ misses }: Misses, now: number): Misses {
  return { misses: misses + 1, waitUntil: misses >= FREE_MISSES ? now + WAIT_MS : 0 };
}

/** A wait that ends more than one wait from now was set before the clock went back, so it ends one wait from now. */
export function capWait<T extends Misses>(misses: T, now: number): T {
  return misses.waitUntil > now + WAIT_MS ? { ...misses, waitUntil: now + WAIT_MS } : misses;
}

export function waitLeft({ waitUntil }: Misses, now: number): number {
  return Math.max(waitUntil - now, 0);
}
