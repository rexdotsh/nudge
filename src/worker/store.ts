import { DEFAULT_THEME, THEMES, type InstanceZone, type Theme } from '../shared/api';
import { DEFAULT_FOLLOW_UP, type FollowUpSetting } from '../shared/fire';
import { parseFollowUpSetting } from '../shared/input';
import { fromStored, type Reminder } from '../shared/reminder';
import { DELIVERY_SCHEMA, Deliveries } from './deliveries';
import { DEVICE_SCHEMA, Devices } from './devices';
import { count, type Sql, type SqlValue } from './sql';

const AGENT_KEYS = `CREATE TABLE IF NOT EXISTS agent_keys (
  id TEXT PRIMARY KEY,
  request TEXT NOT NULL,
  response TEXT NOT NULL
)`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    fire_at INTEGER,
    data TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS reminders_by_version ON reminders (version)`,
  `CREATE INDEX IF NOT EXISTS reminders_by_fire_at ON reminders (fire_at) WHERE fire_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS applied_ops (id TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
  AGENT_KEYS,
  `CREATE TABLE IF NOT EXISTS test_requests (id TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
  ...DEVICE_SCHEMA,
  ...DELIVERY_SCHEMA,
];

// UPGRADES[n - 1] brings a store from version n to n + 1; a new store starts at the latest version.
const UPGRADES = [
  'ALTER TABLE deliveries ADD COLUMN held_at INTEGER',
  "ALTER TABLE devices ADD COLUMN kind TEXT NOT NULL DEFAULT 'device'",
  AGENT_KEYS,
  'ALTER TABLE deliveries ADD COLUMN follow_up INTEGER NOT NULL DEFAULT 0',
];
const SCHEMA_VERSION = String(UPGRADES.length + 1);

export class Store {
  readonly devices: Devices;
  readonly deliveries: Deliveries;

  constructor(private readonly sql: Sql) {
    this.devices = new Devices(sql);
    this.deliveries = new Deliveries(sql);
    sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const version = this.meta('schema');
    if (version === SCHEMA_VERSION) return;
    for (const statement of version === null ? SCHEMA : UPGRADES.slice(Number(version) - 1)) sql.exec(statement);
    this.setMeta('schema', SCHEMA_VERSION);
  }

  meta(key: string): string | null {
    return this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.sql.exec(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }

  version(): number {
    return Number(this.meta('version') ?? 0);
  }

  private nextVersion(): number {
    const version = this.version() + 1;
    this.setMeta('version', String(version));
    return version;
  }

  theme(): Theme {
    const stored = this.meta('theme');
    return THEMES.find((theme) => theme === stored) ?? DEFAULT_THEME;
  }

  /** The latest choice wins by when it was made, so a device coming back online cannot undo a newer one. */
  chooseTheme(theme: Theme, at: number): void {
    if (at < Number(this.meta('theme_at') ?? 0)) return;
    if (theme !== this.theme()) this.nextVersion();
    this.setMeta('theme', theme);
    this.setMeta('theme_at', String(at));
  }

  zone(): InstanceZone {
    return { name: this.meta('zone') ?? 'UTC', fixed: this.meta('zone_fixed') === 'true' };
  }

  /** A change of zone takes a version even when no reminder moves with it, so every device hears of it. */
  setZone({ name, fixed }: InstanceZone): void {
    const current = this.zone();
    if (this.meta('zone') !== null && (current.name !== name || current.fixed !== fixed)) this.nextVersion();
    this.setMeta('zone', name);
    this.setMeta('zone_fixed', String(fixed));
  }

  followUp(): FollowUpSetting {
    return parseFollowUpSetting(JSON.parse(this.meta('follow_up') ?? 'null')) ?? DEFAULT_FOLLOW_UP;
  }

  /** A change takes a version even when no reminder moves with it, so every device hears of it. Returns whether it changed. */
  setFollowUp(followUp: FollowUpSetting): boolean {
    const stored = JSON.stringify(followUp);
    if (stored === JSON.stringify(this.followUp())) return false;
    this.nextVersion();
    this.setMeta('follow_up', stored);
    return true;
  }

  birthdays(): boolean {
    return this.meta('birthdays') === 'true';
  }

  /** A change takes a version even when no reminder moves with it, so every device hears of it. Returns whether it changed. */
  setBirthdays(on: boolean): boolean {
    if (on === this.birthdays()) return false;
    this.nextVersion();
    this.setMeta('birthdays', String(on));
    return true;
  }

  private decoded(query: string, ...bindings: SqlValue[]): Reminder[] {
    return this.sql
      .exec<{ data: string }>(query, ...bindings)
      .toArray()
      .map((row) => fromStored(JSON.parse(row.data)));
  }

  reminder(id: string): Reminder | undefined {
    return this.decoded('SELECT data FROM reminders WHERE id = ?', id)[0];
  }

  reminders(): Reminder[] {
    return this.decoded('SELECT data FROM reminders');
  }

  changedSince(version: number): Reminder[] {
    return this.decoded('SELECT data FROM reminders WHERE version > ? ORDER BY version', version);
  }

  /** Birthdays saved when they came at 9:00 on the day, before they were wished at midnight. */
  birthdaysAtNine(): Reminder[] {
    return this.decoded(
      "SELECT data FROM reminders WHERE data ->> '$.kind' = 'birthday' AND data ->> '$.start' NOT LIKE '%T00:00'",
    );
  }

  dueReminders(now: number): Reminder[] {
    return this.decoded('SELECT data FROM reminders WHERE fire_at <= ? ORDER BY fire_at', now);
  }

  saveReminder(reminder: Reminder, fireAt: number | null): void {
    const version = this.nextVersion();
    this.sql.exec(
      `INSERT INTO reminders (id, version, fire_at, data) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET version = excluded.version, fire_at = excluded.fire_at, data = excluded.data`,
      reminder.id,
      version,
      fireAt,
      JSON.stringify(reminder),
    );
  }

  /** Marks under `lasting` are kept while they are `live` rather than for a fixed time. */
  purgeAlertMarks(before: number, lasting: string, live: ReadonlySet<string>): void {
    this.sql.exec(
      "DELETE FROM meta WHERE key LIKE 'alert:%' AND key NOT LIKE ? AND CAST(value AS INTEGER) < ?",
      `${lasting}%`,
      before,
    );
    const marks = this.sql.exec<{ key: string }>('SELECT key FROM meta WHERE key LIKE ?', `${lasting}%`).toArray();
    for (const { key } of marks) if (!live.has(key)) this.sql.exec('DELETE FROM meta WHERE key = ?', key);
  }

  applied(opId: string): boolean {
    return count(this.sql, 'SELECT COUNT(*) AS count FROM applied_ops WHERE id = ?', opId) > 0;
  }

  recordApplied(opId: string, now: number): void {
    this.sql.exec('INSERT INTO applied_ops (id, at) VALUES (?, ?)', opId, now);
  }

  /** What an agent's Idempotency-Key was first used for, and what that request answered. */
  agentKey(opId: string): { request: string; response: string } | undefined {
    return this.sql
      .exec<{ request: string; response: string }>('SELECT request, response FROM agent_keys WHERE id = ?', opId)
      .toArray()[0];
  }

  recordAgentKey(opId: string, request: string, response: string): void {
    this.sql.exec('INSERT INTO agent_keys (id, request, response) VALUES (?, ?, ?)', opId, request, response);
  }

  testRequest(id: string): number | null {
    return this.sql.exec<{ at: number }>('SELECT at FROM test_requests WHERE id = ?', id).toArray()[0]?.at ?? null;
  }

  recordTestRequest(id: string, at: number): void {
    this.sql.exec('INSERT INTO test_requests (id, at) VALUES (?, ?)', id, at);
  }

  nextWake(): number | null {
    return (
      this.sql
        .exec<{ at: number | null }>(`SELECT MIN(at) AS at FROM (
           SELECT MIN(fire_at) AS at FROM reminders
           UNION ALL SELECT MIN(next_at) FROM deliveries
         )`)
        .toArray()[0]?.at ?? null
    );
  }

  lateCount(before: number): number {
    return count(
      this.sql,
      `SELECT (SELECT COUNT(*) FROM reminders WHERE fire_at < ?) + (SELECT COUNT(*) FROM deliveries WHERE next_at < ?) AS count`,
      before,
      before,
    );
  }
}
