import { expect, test } from 'bun:test';
import { capWait, hashPin, isPin, locksAfter, missed, waitLeft, type Misses } from '../src/app/lib/pin';
import { MINUTE_MS } from '../src/shared/time';

test('only the PIN that was set opens the lock, and each set has its own salt', async () => {
  const [first, again] = await Promise.all([hashPin('2580'), hashPin('2580')]);
  expect(first.salt).not.toBe(again.salt);
  expect(first.hash).not.toBe(again.hash);
  expect(await Promise.all(['2580', '2581', '0852', '', '25800'].map((pin) => isPin(pin, first)))).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
  expect(await isPin('2580', again)).toBe(true);
});

test.each<[string, number | null, number, boolean]>([
  ['a launch always locks', null, 15 * MINUTE_MS, true],
  ['a quick switch does not', MINUTE_MS - 1, MINUTE_MS, false],
  ['away for the whole delay locks', MINUTE_MS, MINUTE_MS, true],
  ['away for longer locks', 20 * MINUTE_MS, 15 * MINUTE_MS, true],
  ['immediately locks as soon as the app leaves', 0, 0, true],
  ['a clock moved back while away locks', -5 * MINUTE_MS, 15 * MINUTE_MS, true],
])('%s', (_, hiddenFor, after, locks) => {
  expect(locksAfter(hiddenFor, after)).toBe(locks);
});

test('the fifth wrong PIN in a row, and each after it, waits 30 seconds, even across a clock change', () => {
  const now = 1_000_000;
  let misses: Misses = { misses: 0, waitUntil: 0 };
  const waits: number[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    misses = missed(misses, now);
    waits.push(waitLeft(misses, now));
  }
  expect(waits).toEqual([0, 0, 0, 0, 30_000, 30_000]);
  expect(waitLeft(misses, now + 30_000)).toBe(0);
  const clockBack = now - 3_600_000;
  expect(waitLeft(capWait(misses, clockBack), clockBack)).toBe(30_000);
  expect(capWait(misses, now + 10_000)).toBe(misses);
});
