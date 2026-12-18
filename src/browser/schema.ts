import type {
  BirthdaysChoice,
  Change,
  FollowUpChoice,
  Health,
  InstanceZone,
  Session,
  Theme,
  ThemeChoice,
  ZoneChoice,
} from '../shared/api';
import type { FollowUpSetting } from '../shared/fire';
import type { StoredReminder } from '../shared/reminder';

export interface Snapshot {
  version: number;
  reminders: StoredReminder[];
  /** The instance zone, from the same response as the reminders; absent before the first sync and in older saves. */
  zone?: InstanceZone;
  /** The instance's follow-up, from the same response; absent before the first sync and in older saves. */
  followUp?: FollowUpSetting;
  /**
   * Birthdays, kept apart from `reminders` so that a bundle from before them sharing this replica never lists them. A
   * replica saved without it, by such a bundle, may lack some, so it syncs again from the start.
   */
  birthdays?: StoredReminder[];
  /** Whether the instance has birthdays on, from the same response; absent before the first sync and in older saves. */
  birthdaysOn?: boolean;
}

export interface Local {
  replica: Snapshot;
  pending: Change[];
}

export type Claim = 'seen' | 'busy' | 'won';

export interface Notices {
  seen: string[];
  claims: Record<string, number>;
}

export interface ThemeState {
  theme: Theme;
  version: number;
  pending: ThemeChoice | null;
}

/** This device's app lock. It keeps a salted hash of the PIN, never the PIN. */
export interface PinLock {
  salt: string;
  hash: string;
  /** How long the app may stay in the background before it locks again, in milliseconds. */
  after: number;
  /** Wrong PINs in a row. */
  misses: number;
  /** Until when no PIN may be tried. */
  waitUntil: number;
}

export const EMPTY_LOCAL: Local = { replica: { version: 0, reminders: [], birthdays: [] }, pending: [] };

export interface Schema {
  session: Session;
  installKey: string;
  vapidPublicKey: string;
  /** Read and written by bundles from before pausing, which may still be open in another tab; see `legacy.ts`. */
  local: Local;
  state: Local;
  notices: Notices;
  zone: { name: string; since: number };
  /** A zone choice made on this device and not yet answered by a sync. */
  zoneChoice: ZoneChoice | null;
  /** A follow-up setting chosen on this device and not yet answered by a sync. */
  followUpChoice: FollowUpChoice | null;
  /** Birthdays turned on or off on this device and not yet answered by a sync. */
  birthdaysChoice: BirthdaysChoice | null;
  zoneControls: boolean;
  health: Health;
  theme: ThemeState;
  /** Never synced: each device has its own lock, or none. */
  lock: PinLock | null;
}
