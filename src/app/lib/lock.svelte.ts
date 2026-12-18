import { flushSync } from 'svelte';
import { amend, remove, update } from '../../browser/kv';
import type { PinLock } from '../../browser/schema';
import { MINUTE_MS } from '../../shared/time';
import { capWait, hashPin, isPin, locksAfter, missed, waitLeft } from './pin';

const DEFAULT_AFTER = MINUTE_MS;

export const LOCK_AFTER_OPTIONS = [
  { value: '0', label: 'Immediately' },
  ...[1, 5, 15].map((minutes) => ({
    value: String(minutes * MINUTE_MS),
    label: `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`,
  })),
];

/** A privacy screen for this device: it hides the app, it does not encrypt what the app keeps. */
class AppLock {
  /** This device asks for a PIN. */
  on = $state(false);
  /** Only the lock screen shows. */
  locked = $state(false);
  after = $state(DEFAULT_AFTER);
  /** Too many wrong PINs in a row: no PIN may be tried for now. */
  waiting = $state(false);
  private hash: string | null = null;
  private hiddenAt: number | null = null;
  /** Counts locks, so a PIN checked before the latest one cannot open it. */
  private generation = 0;
  private waited: ReturnType<typeof setTimeout> | undefined;
  /** The other windows of this app, told whenever the stored lock changes. */
  private readonly others = new BroadcastChannel('nudge-lock');

  async load(): Promise<void> {
    document.addEventListener('visibilitychange', () => (document.hidden ? this.hide() : this.reveal()));
    addEventListener('pagehide', () => this.hide());
    // A page restored from the back/forward cache missed every message sent while it was stored, so it starts over.
    addEventListener('pageshow', (event) => {
      if (event.persisted) void this.launch();
    });
    this.others.addEventListener('message', () => void this.changedElsewhere());
    await this.launch();
  }

  private async launch(): Promise<void> {
    const lock = await this.read();
    if (lock && locksAfter(null, lock.after)) this.lock();
  }

  async unlock(pin: string): Promise<boolean> {
    const generation = this.generation;
    const right = await this.check(pin);
    if (right && generation === this.generation && !document.hidden) this.locked = false;
    return right;
  }

  async check(pin: string): Promise<boolean> {
    const stored = await this.read();
    if (!stored) throw new Error('no PIN is set on this device');
    if (waitLeft(stored, Date.now()) > 0) return false;
    const right = await isPin(pin, stored);
    if (right && stored.misses === 0) return true;
    this.changed(
      await amend('lock', (current) =>
        right ? { ...current, misses: 0, waitUntil: 0 } : { ...current, ...missed(current, Date.now()) },
      ),
    );
    return right;
  }

  async setPin(pin: string): Promise<void> {
    const hash = await hashPin(pin);
    this.changed(
      await update('lock', (current) => ({ ...hash, after: current?.after ?? DEFAULT_AFTER, misses: 0, waitUntil: 0 })),
    );
  }

  async turnOff(): Promise<void> {
    await remove('lock');
    this.changed(undefined);
  }

  async chooseAfter(after: number): Promise<void> {
    this.changed(await amend('lock', (current) => ({ ...current, after })));
  }

  /**
   * Shows only the lock screen in the same task, and with it the stylesheet hides everything else, before any screen or
   * sheet finishes leaving, so neither the app switcher's snapshot nor a modal dialog shows a reminder. Closing the
   * dialogs also makes the lock screen usable at once, since a modal dialog leaves the rest of the page inert.
   */
  private lock(): void {
    this.generation += 1;
    this.locked = true;
    for (const dialog of document.querySelectorAll('dialog')) dialog.close();
    flushSync();
  }

  private hide(): void {
    this.generation += 1;
    this.hiddenAt ??= Date.now();
    if (this.on && locksAfter(0, this.after)) this.lock();
  }

  private reveal(): void {
    if (this.hiddenAt === null) return;
    const away = Date.now() - this.hiddenAt;
    this.hiddenAt = null;
    if (this.on && locksAfter(away, this.after)) this.lock();
  }

  /** Another window set, changed or turned off the PIN, chose another delay, or counted a wrong PIN. */
  private async changedElsewhere(): Promise<void> {
    const before = this.hash;
    const lock = await this.read();
    if (lock && lock.hash !== before) this.lock();
  }

  /** The stored lock, with a wait the clock left too long cut short. */
  private async read(): Promise<PinLock | undefined> {
    const now = Date.now();
    const lock = await amend('lock', (stored) => capWait(stored, now));
    this.show(lock);
    return lock;
  }

  private changed(lock: PinLock | undefined): void {
    this.show(lock);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    this.others.postMessage(null);
  }

  private show(lock: PinLock | undefined): void {
    this.hash = lock?.hash ?? null;
    this.on = lock !== undefined;
    this.after = lock?.after ?? DEFAULT_AFTER;
    if (!lock) this.locked = false;
    clearTimeout(this.waited);
    const left = lock ? waitLeft(lock, Date.now()) : 0;
    this.waiting = left > 0;
    if (this.waiting) this.waited = setTimeout(() => (this.waiting = false), left);
  }
}

export const lock = new AppLock();
