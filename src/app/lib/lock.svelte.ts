import { flushSync } from 'svelte';
import { get, set } from '../../browser/kv';
import type { PinLock } from '../../browser/schema';
import { MINUTE_MS } from '../../shared/time';
import { hashPin, isPin, locksAfter, missed, waitLeft } from './pin';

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
  private saved: PinLock | null = null;
  private hiddenAt: number | null = null;
  private waited: ReturnType<typeof setTimeout> | undefined;

  async load(): Promise<void> {
    document.addEventListener('visibilitychange', () => (document.hidden ? this.hide() : this.reveal()));
    addEventListener('pagehide', () => this.hide());
    this.show((await get('lock')) ?? null);
    this.locked = this.on && locksAfter(null, this.after);
  }

  async unlock(pin: string): Promise<boolean> {
    const right = await this.check(pin);
    if (right) this.locked = false;
    return right;
  }

  async check(pin: string): Promise<boolean> {
    const saved = this.saved;
    if (!saved) throw new Error('no PIN is set on this device');
    if (waitLeft(saved, Date.now()) > 0) return false;
    if (await isPin(pin, saved)) {
      if (saved.misses > 0) await this.save({ ...saved, misses: 0, waitUntil: 0 });
      return true;
    }
    await this.save({ ...saved, ...missed(saved, Date.now()) });
    return false;
  }

  async setPin(pin: string): Promise<void> {
    await this.save({ ...(await hashPin(pin)), after: this.after, misses: 0, waitUntil: 0 });
  }

  async turnOff(): Promise<void> {
    await this.save(null);
  }

  async chooseAfter(after: number): Promise<void> {
    if (this.saved) await this.save({ ...this.saved, after });
  }

  private hide(): void {
    this.hiddenAt ??= Date.now();
    if (!this.on || !locksAfter(0, this.after)) return;
    // Locking as the app leaves, not as it returns, keeps reminders out of the app switcher's snapshot.
    this.locked = true;
    flushSync();
  }

  private reveal(): void {
    if (this.hiddenAt === null) return;
    if (this.on && locksAfter(Date.now() - this.hiddenAt, this.after)) this.locked = true;
    this.hiddenAt = null;
  }

  private async save(lock: PinLock | null): Promise<void> {
    await set('lock', lock);
    this.show(lock);
  }

  private show(lock: PinLock | null): void {
    this.saved = lock;
    this.on = lock !== null;
    this.after = lock?.after ?? DEFAULT_AFTER;
    clearTimeout(this.waited);
    const left = lock ? waitLeft(lock, Date.now()) : 0;
    this.waiting = left > 0;
    if (this.waiting) this.waited = setTimeout(() => (this.waiting = false), left);
  }
}

export const lock = new AppLock();
