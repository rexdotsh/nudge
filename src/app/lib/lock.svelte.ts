import { flushSync } from 'svelte';
import { set, update } from '../../browser/kv';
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
  private saved: PinLock | null = null;
  private hiddenAt: number | null = null;
  /** Counts locks, so a PIN checked before the latest one cannot open it. */
  private generation = 0;
  private waited: ReturnType<typeof setTimeout> | undefined;

  async load(): Promise<void> {
    document.addEventListener('visibilitychange', () => (document.hidden ? this.hide() : void this.reveal()));
    addEventListener('pagehide', () => this.hide());
    await this.reload();
    if (this.on && locksAfter(null, this.after)) this.lock();
  }

  async unlock(pin: string): Promise<boolean> {
    const generation = this.generation;
    const right = await this.check(pin);
    if (right && generation === this.generation && !document.hidden) this.release();
    return right;
  }

  async check(pin: string): Promise<boolean> {
    const saved = await this.reload();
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

  /**
   * Hides everything else in the same task, before any screen or sheet finishes leaving, so neither the app switcher's
   * snapshot nor a modal dialog above the lock screen shows a reminder. Closing the dialogs also makes the lock screen
   * usable at once, since a modal dialog leaves the rest of the page inert.
   */
  private lock(): void {
    this.generation += 1;
    this.locked = true;
    document.documentElement.dataset.locked = '';
    for (const dialog of document.querySelectorAll('dialog')) dialog.close();
    flushSync();
  }

  private release(): void {
    this.locked = false;
    delete document.documentElement.dataset.locked;
  }

  private hide(): void {
    this.generation += 1;
    this.hiddenAt ??= Date.now();
    if (this.on && locksAfter(0, this.after)) this.lock();
  }

  /** Another window may have set, changed or removed the PIN while this one was away. */
  private async reveal(): Promise<void> {
    if (this.hiddenAt === null) return;
    const away = Date.now() - this.hiddenAt;
    this.hiddenAt = null;
    if (this.on && locksAfter(away, this.after)) this.lock();
    await this.reload();
    if (this.on && !this.locked && locksAfter(away, this.after)) this.lock();
  }

  private async reload(): Promise<PinLock | null> {
    const now = Date.now();
    const lock = await update('lock', (stored = null) => stored && { ...stored, ...capWait(stored, now) });
    this.show(lock);
    return lock;
  }

  private async save(lock: PinLock | null): Promise<void> {
    await set('lock', lock);
    this.show(lock);
  }

  private show(lock: PinLock | null): void {
    this.saved = lock;
    this.on = lock !== null;
    this.after = lock?.after ?? DEFAULT_AFTER;
    if (!lock && this.locked) this.release();
    clearTimeout(this.waited);
    const left = lock ? waitLeft(lock, Date.now()) : 0;
    this.waiting = left > 0;
    if (this.waiting) this.waited = setTimeout(() => (this.waiting = false), left);
  }
}

export const lock = new AppLock();
