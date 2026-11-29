import type { Change, InstanceZone, SyncResponse } from '../shared/api';
import { parseOp } from '../shared/input';
import { applyOp } from '../shared/ops';
import type { FollowUpSetting } from '../shared/fire';
import { fromStored, type Reminder } from '../shared/reminder';
import type { Snapshot } from './schema';

export class Replica {
  private readonly server = new Map<string, Reminder>();
  version = 0;
  zone: InstanceZone | null = null;
  followUp: FollowUpSetting | null = null;
  birthdays: boolean | null = null;
  /** Holds every birthday up to `version`, which a replica an older bundle saved may not. */
  private complete = true;

  constructor(snapshot?: Snapshot) {
    if (!snapshot) return;
    this.version = snapshot.version;
    this.zone = snapshot.zone ?? null;
    this.followUp = snapshot.followUp ?? null;
    this.birthdays = snapshot.birthdaysOn ?? null;
    this.complete = snapshot.birthdays !== undefined;
    for (const reminder of [...snapshot.reminders, ...(snapshot.birthdays ?? [])]) {
      this.server.set(reminder.id, fromStored(reminder));
    }
  }

  /** The version to sync birthdays from: the start, until this replica is known to hold every one. */
  birthdaysSince(): number {
    return this.complete ? this.version : 0;
  }

  receive(response: SyncResponse, since = this.version, birthdaysSince = since): void {
    if (response.version < this.version && !(response.reset && this.version >= since)) return;
    if (response.reset) this.server.clear();
    // A server from before birthdays, after a rollback, sends rows without their kind and none of its birthdays.
    for (const reminder of response.reminders) this.server.set(reminder.id, fromStored(reminder));
    this.version = response.version;
    this.zone = response.zone;
    this.followUp = response.followUp;
    this.birthdays = response.birthdays ?? null;
    this.complete = response.birthdays !== undefined && (this.complete || birthdaysSince === 0 || response.reset);
  }

  snapshot(): Snapshot {
    const all = [...this.server.values()];
    return {
      version: this.version,
      reminders: all.filter((reminder) => reminder.kind === 'reminder'),
      birthdays: this.complete ? all.filter((reminder) => reminder.kind === 'birthday') : undefined,
      zone: this.zone ?? undefined,
      followUp: this.followUp ?? undefined,
      birthdaysOn: this.birthdays ?? undefined,
    };
  }

  /**
   * The zone this device may plan notifications in: only one the server confirmed, never one guessed from where the
   * device is now, which the server may not adopt. Null before the first sync, or after an older bundle saved the
   * replica without it, until the next sync brings it back.
   */
  plannedZone(): string | null {
    return this.zone?.name ?? null;
  }

  view(pending: readonly Change[], zone: string): Reminder[] {
    const merged = new Map(this.server);
    for (const { op: queued, at } of pending) {
      // An older bundle may have queued it without fields added since, which reading it again fills in.
      const op = parseOp(queued);
      const next = op && applyOp(merged.get(op.id), op, { now: at, zone });
      if (next) merged.set(next.id, next);
    }
    return [...merged.values()];
  }
}
