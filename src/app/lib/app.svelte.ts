import { ApiRejected, Unreachable, request } from '../../browser/api';
import { clearAllBut, get, set, update } from '../../browser/kv';
import { Replica } from '../../browser/replica';
import type { Local } from '../../browser/schema';
import { batch } from '../../browser/batch';
import { isWorkerMessage } from '../../browser/messages';
import { commit, currentZone, enqueue, readLocal } from '../../browser/outbox';
import {
  MAX_REQUEST_BYTES,
  type BirthdaysChoice,
  type Change,
  type FollowUpChoice,
  type Health,
  type SyncRequest,
  type Theme,
  type ZoneChoice,
} from '../../shared/api';
import { BASE64URL } from '../../shared/encoding';
import type { Op } from '../../shared/ops';
import { DEFAULT_FOLLOW_UP, type FollowUpSetting } from '../../shared/fire';
import type { Reminder } from '../../shared/reminder';
import { DAY_MS, offsetAt } from '../../shared/time';
import { ulid } from '../../shared/ulid';
import { Connection } from './connection';
import { ForegroundGate } from './gate';
import { lock } from './lock.svelte';
import { DEVICE_LABELS, detectPlatform } from './platform';
import { pushPermission, type PushPermission } from 'declarative-web-push/client';
import { enablePush, syncSubscription, watchPermission } from './push';
import { appearance } from './theme.svelte';

type Phase = 'loading' | 'enroll' | 'ready' | 'failed';

type Freshness = 'catching-up' | 'offline' | 'synced';

const KEEPALIVE_BYTES = 48 * 1024;
const TRAVEL_WINDOW_MS = 7 * DAY_MS;

class App {
  phase = $state<Phase>('loading');
  reminders = $state.raw<Reminder[]>([]);
  online = $state(true);
  now = $state(Date.now());
  /** Where this device is. */
  here = $state(currentZone());
  /** The zone reminders are shown in, the same on every device; before the server confirms one, this device's. */
  zone = $state(currentZone());
  /** The zone the server confirmed, the only one notifications are planned in. */
  plannedZone = $state<string | null>(null);
  private zoneFixed = $state(false);
  private zoneChoice = $state.raw<ZoneChoice | null>(null);
  /** The zone reminders stay in, counting a choice not yet sent; null while they follow the devices. */
  readonly fixedZone = $derived(this.zoneChoice ? this.zoneChoice.zone : this.zoneFixed ? this.zone : null);
  /** This device's clock reads another time than the zone reminders are shown in. */
  readonly away = $derived(offsetAt(this.now, this.here) !== offsetAt(this.now, this.zone));
  private confirmedFollowUp = $state<FollowUpSetting | null>(null);
  private followUpChoice = $state.raw<FollowUpChoice | null>(null);
  /** The instance's follow-up, counting a choice not yet sent. */
  readonly followUp = $derived(this.followUpChoice?.followUp ?? this.confirmedFollowUp ?? DEFAULT_FOLLOW_UP);
  private confirmedBirthdays = $state<boolean | null>(null);
  private birthdaysChoice = $state.raw<BirthdaysChoice | null>(null);
  /** Whether the instance has birthdays on, counting a choice not yet sent. */
  readonly birthdays = $derived(this.birthdaysChoice?.birthdays ?? this.confirmedBirthdays ?? false);
  travelling = $state(false);
  zoneControls = $state(false);
  notifications = $state<PushPermission>(pushPermission());
  freshness = $state<Freshness>('catching-up');
  health = $state.raw<Health | null>(null);
  deviceId = $state<string | null>(null);
  readonly platform = detectPlatform();

  private replica = new Replica();
  private pending: Change[] = [];
  private token: string | null = null;
  private connection: Connection | null = null;
  private connected: () => void = () => {};
  private inflight: Promise<void> | null = null;
  private again = false;
  private healthRequests = 0;
  private readonly gate = new ForegroundGate(document.visibilityState === 'visible');

  async start(connected: () => void): Promise<void> {
    this.connected = connected;
    navigator.serviceWorker?.addEventListener('message', ({ data }) => {
      if (isWorkerMessage(data) && data.kind === 'changed') void this.reloadLocal().then(() => this.sync());
    });
    document.addEventListener('visibilitychange', () => this.visibilityChanged());
    watchPermission(() => void this.permissionChanged());
    let session;
    try {
      [session, this.health, this.zoneControls] = await Promise.all([
        get('session'),
        get('health').then((health) => health ?? null),
        get('zoneControls').then((on) => on ?? false),
        this.reloadLocal(),
        this.noteZone(),
        appearance.load(),
        lock.load(),
      ]);
    } catch (error) {
      console.error('local storage is unavailable', error);
      this.phase = 'failed';
      return;
    }
    this.deviceId = session?.deviceId ?? null;
    this.phase = session ? 'ready' : 'enroll';
    if (session) this.connect(session.token);
    setInterval(() => {
      this.now = Date.now();
    }, 30_000);
  }

  async enroll(kind: 'setup' | 'join', code: string): Promise<void> {
    const key = (await get('installKey')) ?? crypto.getRandomValues(new Uint8Array(16)).toBase64(BASE64URL);
    await set('installKey', key);
    const session = await request(kind, {
      code,
      device: {
        key,
        label: DEVICE_LABELS[this.platform],
        platform: this.platform,
        zone: this.here,
        locale: navigator.language,
      },
    });
    await set('session', session);
    this.deviceId = session.deviceId;
    this.phase = 'ready';
    this.connect(session.token);
    this.refreshDevices();
  }

  /**
   * Signs this device out and removes what it keeps, so it can be set up again; the reminders stay on the server. It
   * refuses, and keeps everything, while anything made here has not reached the server.
   */
  async forget(): Promise<boolean> {
    if (!(await this.sendAll())) return false;
    if (this.deviceId) {
      try {
        await request('revoke', { id: this.deviceId });
      } catch (error) {
        if (!(error instanceof Unreachable || error instanceof ApiRejected)) throw error;
        console.warn('this device stays listed on the server until another device removes it', error);
      }
    }
    this.connection?.close();
    this.connection = null;
    // The install key lets setting up again find this device on the server if it could not be removed just now.
    await clearAllBut(['installKey']);
    location.reload();
    return true;
  }

  /** Sends everything made here, including what the service worker queued, until nothing is left or a sync gets none. */
  private async sendAll(before = Infinity): Promise<boolean> {
    await this.reloadLocal();
    const left = this.unsent();
    if (left === 0 || left >= before) return left === 0;
    await this.sync();
    return this.sendAll(left);
  }

  /** Changes and choices made here that no sync has answered yet. */
  private unsent(): number {
    const choices = [appearance.pending, this.zoneChoice, this.followUpChoice, this.birthdaysChoice];
    return this.pending.length + choices.filter((choice) => choice !== null).length;
  }

  private refreshDevices(): void {
    void this.refreshHealth().catch((error: unknown) => {
      if (!(error instanceof Unreachable)) throw error;
      console.warn('devices not fetched yet; Settings will fetch them', error);
    });
  }

  async refreshHealth(): Promise<void> {
    const asked = ++this.healthRequests;
    const health = await request('health', null);
    if (asked !== this.healthRequests) return;
    this.health = health;
    await set('health', health);
  }

  async apply(op: Op): Promise<Reminder | undefined> {
    await this.applyAll([op]);
    return this.reminders.find((reminder) => reminder.id === op.id);
  }

  async applyAll(ops: readonly Op[]): Promise<void> {
    this.show(await enqueue(ops));
    void this.sync();
  }

  async chooseTheme(theme: Theme): Promise<void> {
    await appearance.choose(theme);
    void this.sync();
  }

  async chooseZone(zone: string | null): Promise<void> {
    const choice = { id: ulid(), zone, at: Date.now() };
    await set('zoneChoice', choice);
    this.zoneChoice = choice;
    void this.sync();
  }

  async chooseFollowUp(followUp: FollowUpSetting): Promise<void> {
    const choice = { id: ulid(), followUp, at: Date.now() };
    await set('followUpChoice', choice);
    this.followUpChoice = choice;
    void this.sync();
  }

  async chooseBirthdays(birthdays: boolean): Promise<void> {
    const choice = { id: ulid(), birthdays, at: Date.now() };
    await set('birthdaysChoice', choice);
    this.birthdaysChoice = choice;
    void this.sync();
  }

  sync(): Promise<void> {
    if (this.inflight) {
      this.again = true;
      return this.inflight;
    }
    this.inflight = this.exchange().finally(() => {
      this.inflight = null;
      if (this.again) {
        this.again = false;
        void this.sync();
      }
    });
    return this.inflight;
  }

  private async exchange(): Promise<void> {
    const connection = this.connection;
    if (!connection) return;
    const current = this.gate.attempt();
    const settled = (outcome: Exclude<Freshness, 'catching-up'>) => {
      if (current() && this.freshness !== 'synced') this.freshness = outcome;
    };
    const sent = batch(this.pending, MAX_REQUEST_BYTES);
    const sending: SyncRequest = {
      since: this.replica.version,
      zone: currentZone(),
      changes: sent,
      theme: appearance.pending,
      zoneChoice: this.zoneChoice,
      followUpChoice: this.followUpChoice,
      birthdaysChoice: this.birthdaysChoice,
      birthdaysSince: this.replica.birthdaysSince(),
    };
    this.here = sending.zone;
    this.refresh();
    try {
      const response = await connection.sync(sending);
      if (this.connection !== connection) return;
      const [local, zoneChoice, followUpChoice, birthdaysChoice] = await Promise.all([
        commit(response, sending),
        update('zoneChoice', (choice = null) => (choice?.id === sending.zoneChoice?.id ? null : choice)),
        update('followUpChoice', (choice = null) => (choice?.id === sending.followUpChoice?.id ? null : choice)),
        update('birthdaysChoice', (choice = null) => (choice?.id === sending.birthdaysChoice?.id ? null : choice)),
        appearance.receive(response, sending.theme),
      ]);
      if (local.pending.length > 0) this.again = true;
      this.zoneChoice = zoneChoice;
      this.followUpChoice = followUpChoice;
      this.birthdaysChoice = birthdaysChoice;
      this.show(local);
      this.online = true;
      settled('synced');
    } catch (error) {
      if (this.connection !== connection) return;
      if (error instanceof Unreachable) {
        this.online = false;
        settled('offline');
      } else if (error instanceof ApiRejected && error.code === 'unauthorized') this.phase = 'enroll';
      else throw error;
    }
  }

  private connect(token: string): void {
    this.connection?.close();
    this.token = token;
    this.connection = new Connection(
      token,
      (version) => {
        if (version > this.replica.version) void this.sync();
      },
      () => {
        this.connected();
        void this.sync();
      },
    );
    this.connection.open();
    void this.sync();
    void this.permissionChanged();
  }

  private visibilityChanged(): void {
    this.gate.changed(document.visibilityState === 'visible');
    if (document.visibilityState === 'visible') {
      void this.noteZone();
      this.connection?.open();
      void this.reloadLocal().then(() => this.sync());
      void this.permissionChanged();
      return;
    }
    this.freshness = 'catching-up';
    if (this.unsent() > 0 && this.token) {
      void request(
        'sync',
        {
          since: this.replica.version,
          zone: this.here,
          changes: batch(this.pending, KEEPALIVE_BYTES),
          theme: appearance.pending,
          zoneChoice: this.zoneChoice,
          followUpChoice: this.followUpChoice,
          birthdaysChoice: this.birthdaysChoice,
          birthdaysSince: this.replica.birthdaysSince(),
        },
        { keepalive: true, token: this.token },
      ).catch((error: unknown) => console.warn('flush on hide failed; it will be replayed on open', error));
    }
  }

  private async permissionChanged(): Promise<void> {
    const state = pushPermission();
    if (state !== 'granted' || this.phase !== 'ready') {
      this.notifications = state;
      return;
    }
    const enabled = this.notifications === 'granted';
    try {
      await syncSubscription();
    } catch (error) {
      console.warn('subscribing needs a tap on this browser', error);
      this.notifications = pushPermission() === 'granted' ? 'prompt' : pushPermission();
      return;
    }
    this.notifications = pushPermission();
    if (!enabled && this.notifications === 'granted') this.refreshDevices();
  }

  async showZoneControls(on: boolean): Promise<void> {
    this.zoneControls = on;
    await set('zoneControls', on);
  }

  async enableNotifications(): Promise<PushPermission> {
    this.notifications = await enablePush();
    if (this.notifications === 'granted') this.refreshDevices();
    return this.notifications;
  }

  private async noteZone(): Promise<void> {
    const name = currentZone();
    this.here = name;
    const seen = await update('zone', (previous) =>
      previous?.name === name ? previous : { name, since: previous ? Date.now() : 0 },
    );
    this.travelling = seen.since > 0 && Date.now() - seen.since < TRAVEL_WINDOW_MS;
  }

  private async reloadLocal(): Promise<void> {
    const [local, zoneChoice, followUpChoice, birthdaysChoice] = await Promise.all([
      readLocal(),
      get('zoneChoice'),
      get('followUpChoice'),
      get('birthdaysChoice'),
    ]);
    this.zoneChoice = zoneChoice ?? null;
    this.followUpChoice = followUpChoice ?? null;
    this.birthdaysChoice = birthdaysChoice ?? null;
    this.show(local);
  }

  private show(local: Local): void {
    this.replica = new Replica(local.replica);
    this.pending = local.pending;
    this.refresh();
  }

  private refresh(): void {
    this.plannedZone = this.replica.plannedZone();
    this.zone = this.plannedZone ?? this.here;
    this.zoneFixed = this.replica.zone?.fixed ?? false;
    this.confirmedFollowUp = this.replica.followUp;
    this.confirmedBirthdays = this.replica.birthdays;
    this.reminders = this.replica.view(this.pending, this.zone);
  }
}

export const app = new App();
