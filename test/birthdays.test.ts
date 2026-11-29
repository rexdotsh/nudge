import { beforeEach, describe, expect, test } from 'bun:test';
import { withLegacy } from '../src/browser/legacy';
import { Replica } from '../src/browser/replica';
import { EMPTY_LOCAL, type Local } from '../src/browser/schema';
import type { Change, SyncResponse } from '../src/shared/api';
import { movedZone, nextFireAt, type FollowUpSetting } from '../src/shared/fire';
import { parseFields } from '../src/shared/input';
import { fireId } from '../src/shared/notification';
import { applyOp, type Op } from '../src/shared/ops';
import { isLate, lateCount, type Reminder, type ReminderFields } from '../src/shared/reminder';
import { formatDate, formatLocal, toLocal } from '../src/shared/time';
import { ulid } from '../src/shared/ulid';
import { upcoming } from '../src/app/lib/birthdays';
import { SETUP_CODE, ZONE, device, harness, keys } from './harness';
import { ID, at, fields, fireThrough } from './planning';

const WEEK = 7 * 24 * 60;

function birthday(overrides: Partial<ReminderFields>, now: string, zone = ZONE): Reminder {
  const parsed = parseFields(fields({ kind: 'birthday', title: 'Riya', alerts: [WEEK], ...overrides }));
  const created = parsed && applyOp(undefined, { type: 'put', id: ID, fields: parsed }, { now: at(now, zone), zone });
  if (!created) throw new Error('birthday rejected');
  return created;
}

const sent = (reminder: Reminder, until: string, zone = ZONE, followUp: FollowUpSetting = 'off') => {
  const fired = fireThrough(reminder, at(until, zone), zone, followUp);
  const notices = fired.notices.map((notice) => `${notice.alert} ${formatLocal(toLocal(notice.at, zone))}`);
  return { reminder: fired.reminder, notices };
};

describe('planning a birthday', () => {
  test.each<[string, string, string, string, string[], string, string]>([
    [
      'February 29 notifies on the 28th in other years',
      '2000-02-29T09:00',
      '2027-01-10T12:00',
      '2028-03-01T12:00',
      ['early 2027-02-21T09:00', 'due 2027-02-28T09:00', 'early 2028-02-22T09:00', 'due 2028-02-29T09:00'],
      '2027-02-28T09:00',
      '2029-02-28T09:00',
    ],
    [
      'added on the day before its time notifies that day, without a late heads-up',
      '2000-03-20T09:00',
      '2026-03-20T08:00',
      '2026-03-21T12:00',
      ['due 2026-03-20T09:00'],
      '2026-03-20T09:00',
      '2027-03-20T09:00',
    ],
    [
      'added on the day after its time is still today’s, and notifies next year',
      '2000-03-20T09:00',
      '2026-03-20T10:00',
      '2027-03-20T23:59',
      ['early 2027-03-13T09:00', 'due 2027-03-20T09:00'],
      '2026-03-20T09:00',
      '2027-03-20T09:00',
    ],
    [
      'a heads-up a week before January 3 comes in December',
      '2000-01-03T09:00',
      '2026-12-01T12:00',
      '2027-01-04T12:00',
      ['early 2026-12-27T09:00', 'due 2027-01-03T09:00'],
      '2027-01-03T09:00',
      '2028-01-03T09:00',
    ],
  ])('%s', (_, start, created, until, notices, firstDue, dueAfter) => {
    const made = birthday({ start }, created);
    expect(made.due).toBe(firstDue);
    expect(sent(made, until)).toEqual({ reminder: expect.objectContaining({ due: dueAfter }), notices });
  });

  test.each([
    ['Asia/Kolkata', '2000-03-20T09:00', '2026-03-20T23:59', '2026-03-21T00:00'],
    // A 25-hour day, as clocks go back.
    ['America/New_York', '2000-11-01T09:00', '2026-11-01T23:59', '2026-11-02T00:00'],
    // Clocks there go from 00:00 straight to 01:00, so the day ends at 01:00.
    ['America/Santiago', '2000-09-05T09:00', '2026-09-05T23:59', '2026-09-06T00:00'],
  ])('in %s it is today’s birthday until the day ends, then it moves on once', (zone, start, last, end) => {
    const made = birthday({ start }, `${last.slice(0, 10)}T08:00`, zone);
    const day = made.due;
    const { reminder, notices } = sent(made, last, zone);
    expect([reminder.due, notices.length, nextFireAt(reminder, zone, 'off')]).toEqual([day, 1, at(end, zone)]);
    const after = sent(reminder, `${end.slice(0, 10)}T23:00`, zone);
    expect(after.reminder.due).toBe(`${Number(day?.slice(0, 4)) + 1}${day?.slice(4)}`);
    expect(after.notices).toEqual([]);
  });

  test.each([
    ['west after it notified', 'Asia/Kolkata', 'America/Los_Angeles', '2026-03-20T10:00', 1],
    ['east past the end of its day', 'America/Los_Angeles', 'Asia/Tokyo', '2026-03-20T10:00', 1],
    [
      'east to where its time has passed, before it notified',
      'America/Los_Angeles',
      'Asia/Tokyo',
      '2026-03-19T20:00',
      1,
    ],
  ])('moving %s, it notifies once and moves on to next year', (_, from, to, moved, notified) => {
    const before = sent(birthday({ start: '2000-03-20T09:00', alerts: [] }, '2026-03-01T12:00', from), moved, from);
    const after = fireThrough(movedZone(before.reminder, from, to), at('2026-03-22T12:00', to), to, 'off');
    expect(before.notices.length + after.notices.length).toBe(notified);
    expect(after.reminder.due).toBe('2027-03-20T09:00');
  });

  test('a birthday is never late, never nags and is never followed up', () => {
    const made = birthday({ start: '2000-03-20T09:00', important: true }, '2026-03-01T12:00');
    const { reminder, notices } = sent(made, '2026-03-20T23:00', ZONE, { every: 15 });
    expect(notices).toEqual(['early 2026-03-13T09:00', 'due 2026-03-20T09:00']);
    expect([reminder.important, isLate(reminder, at('2026-03-20T12:00'), ZONE)]).toEqual([false, false]);
    expect(lateCount([reminder], at('2026-03-20T12:00'), ZONE)).toBe(0);
  });
});

const riya = () => birthday({ start: '2000-03-20T09:00' }, '2026-03-01T12:00');

// A replica that has not synced since midnight still holds yesterday's due.
test.each<[string, string, string, number, number]>([
  ['on the day, after it notified', '2026-03-20T23:00', '2026-03-20', 0, 26],
  ['the day after, before a sync rolls it', '2026-03-21T00:30', '2027-03-20', 364, 27],
  ['a year later, never synced', '2027-03-15T12:00', '2027-03-20', 5, 27],
  ['on the day a year later', '2027-03-20T08:00', '2027-03-20', 0, 27],
])('the app counts down to a birthday from the clock: %s', (_, now, next, days, turns) => {
  const cached = birthday({ start: '2000-03-20T09:00', born: 2000 }, '2026-03-01T12:00');
  const [entry] = upcoming([cached], at(now), ZONE);
  expect(entry && { next: formatDate(entry.next), days: entry.days, turns: entry.turns }).toEqual({
    next,
    days,
    turns,
  });
});

describe('changing a birthday', () => {
  const clock = { now: at('2026-03-20T10:00'), zone: ZONE };
  const due = '2026-03-20T09:00';

  test.each<[string, Op]>([
    ['complete', { type: 'complete', id: ID, due }],
    ['skip', { type: 'skip', id: ID, due }],
    ['snooze', { type: 'snooze', id: ID, due, until: clock.now + 60_000 }],
    ['pause', { type: 'pause', id: ID, until: null }],
    ['reopen', { type: 'reopen', id: ID, due, revision: 1 }],
    ['turn into a reminder', { type: 'put', id: ID, fields: { ...riya(), kind: 'reminder' } }],
    [
      'give a year still to come',
      { type: 'put', id: ID, fields: { ...riya(), born: 2027, start: '2027-03-20T09:00' } },
    ],
  ])('it cannot %s', (_, op) => {
    expect(applyOp(riya(), op, clock)).toBeNull();
  });

  test('a reminder cannot become a birthday, and a birthday can be deleted and restored', () => {
    const reminder = applyOp(undefined, { type: 'put', id: ID, fields: fields() }, clock);
    const asBirthday = parseFields({ ...fields(), kind: 'birthday' });
    expect(reminder && asBirthday && applyOp(reminder, { type: 'put', id: ID, fields: asBirthday }, clock)).toBeNull();
    const deleted = applyOp(riya(), { type: 'delete', id: ID }, clock);
    expect(deleted && applyOp(deleted, { type: 'restore', id: ID }, clock)?.deleted).toBe(false);
  });

  test.each<[string, Partial<ReminderFields> | Record<string, unknown>, Partial<ReminderFields> | null]>([
    [
      'takes the month and day of start, at 9:00 in the instance zone, without a year',
      { start: '2031-07-04T18:30', zone: 'Europe/London', repeat: null, important: true },
      {
        start: '2000-07-04T09:00',
        zone: null,
        repeat: { rule: 'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=4', anchor: 'schedule' },
      },
    ],
    [
      'puts the year of birth in start',
      { start: '2028-02-29T09:00', born: 1996 },
      { start: '1996-02-29T09:00', repeat: { rule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', anchor: 'schedule' } },
    ],
    ['refuses February 29 of a year without it', { start: '2000-02-29T09:00', born: 1997 }, null],
    ['refuses a year that is not a whole number', { born: 1990.5 }, null],
    ['refuses a year long past', { born: 1200 }, null],
    ['refuses a year on a reminder', { kind: 'reminder', born: 1990 }, null],
    ['refuses an unknown kind', { kind: 'anniversary' }, null],
  ])('a birthday %s', (_, given, expected) => {
    const parsed = parseFields({ ...fields({ kind: 'birthday' }), ...given });
    expect(parsed).toEqual(expected && expect.objectContaining(expected));
  });

  test('fields from a bundle from before birthdays make a reminder', () => {
    const { kind: _, born: __, ...old } = fields();
    expect(parseFields(old)).toEqual(fields());
  });
});

describe('birthdays on the server', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  // The harness starts at 07:30 in its zone, on October 12.
  const TODAY = '2026-10-12T09:00';
  const NINE = at(TODAY);

  async function setUp() {
    const { deviceId } = await h.ok('setup', { code: SETUP_CODE, device: device('iPhone') });
    await h.ok('subscribe', keys(1), deviceId);
    const id = ulid(h.state.now);
    const parsed = parseFields(fields({ kind: 'birthday', start: '2000-10-12T09:00', alerts: [WEEK] }));
    if (!parsed) throw new Error('birthday rejected');
    await h.sync(deviceId, [{ type: 'put', id, fields: parsed }]);
    return { deviceId, id };
  }

  const choose = (deviceId: string, birthdays: boolean, choice = { id: ulid(), at: h.state.now }) =>
    h.ok('sync', { since: 0, zone: ZONE, changes: [], birthdaysChoice: { ...choice, birthdays } }, deviceId);

  test('only a client that keeps birthdays apart gets them, and rows from before birthdays are reminders', async () => {
    const { deviceId, id } = await setUp();
    const reminder = await h.put(deviceId);
    h.db.run("UPDATE reminders SET data = json_remove(data, '$.kind', '$.born') WHERE id = ?", [reminder]);
    const kinds = async (birthdaysSince?: number) => {
      const { reminders } = await h.ok('sync', { since: 0, zone: ZONE, changes: [], birthdaysSince }, deviceId);
      return Object.fromEntries(reminders.map((r) => [r.id, r.kind]));
    };
    expect(await kinds()).toEqual({ [reminder]: 'reminder' });
    expect(await kinds(0)).toEqual({ [reminder]: 'reminder', [id]: 'birthday' });
  });

  test.each<[string, (deviceId: string) => Promise<unknown>, number]>([
    ['they are off', async () => {}, 0],
    ['they are turned on before its time', (deviceId) => choose(deviceId, true), 1],
    [
      'they are turned on after its time, with no backlog',
      async (deviceId) => {
        await h.runAlarm();
        h.state.now = NINE + 60_000;
        await choose(deviceId, true);
      },
      0,
    ],
    [
      'they are turned on after its time, before its alarm has run',
      async (deviceId) => {
        h.state.now = NINE + 60_000;
        await choose(deviceId, true);
      },
      0,
    ],
  ])('a birthday notifies only while birthdays are on: %s', async (_, change, pushes) => {
    const { deviceId } = await setUp();
    await change(deviceId);
    await h.runAlarmsThrough(at('2026-10-13T12:00'));
    expect(new Set(h.state.pushes.map(({ message }) => message.notification.data.fire)).size).toBe(pushes);
    expect(h.state.alarm).toBe(at('2027-10-05T09:00'));
  });

  test('turning birthdays off stops one being resent, and a replayed or older choice does not undo a newer one', async () => {
    const { deviceId, id } = await setUp();
    const on = { id: ulid(), at: h.state.now };
    expect((await choose(deviceId, true, on)).birthdays).toBe(true);
    h.state.status = () => 503;
    await h.runAlarm();
    expect(h.state.pushes.at(-1)?.message.notification.data.fire).toBe(fireId(id, { at: NINE, due: TODAY }));
    expect(h.state.alarm).toBeLessThan(at('2026-10-13T00:00'));
    h.state.now += 60_000;
    expect((await choose(deviceId, false)).birthdays).toBe(false);
    expect((await choose(deviceId, true, on)).birthdays).toBe(false);
    const sentBefore = h.state.pushes.length;
    h.state.status = () => 201;
    await h.runAlarmsThrough(at('2026-10-13T12:00'));
    expect(h.state.pushes.length).toBe(sentBefore);
  });
});

test.each([
  ['caught up with the server', 0],
  ['ahead of a server restored from a backup', 4],
])('a replica an older bundle saved, which may lack birthdays, catches up on them when %s', async (_, ahead) => {
  const h = harness();
  const { deviceId } = await h.ok('setup', { code: SETUP_CODE, device: device('iPhone') });
  const reminder = await h.put(deviceId);
  const parsed = parseFields(fields({ kind: 'birthday', start: '2000-10-12T09:00' }));
  const id = ulid(h.state.now + 1);
  const { version, reminders } = await h.sync(deviceId, [{ type: 'put', id, fields: parsed ?? fields() }]);
  const replica = new Replica({ version: version + ahead, reminders });
  const cursors = { since: replica.version, birthdaysSince: replica.birthdaysSince() };
  const response = await h.ok('sync', { ...cursors, zone: ZONE, changes: [] }, deviceId);
  replica.receive(response, cursors.since, cursors.birthdaysSince);
  expect(replica.version).toBe(version);
  expect(replica.birthdaysSince()).toBe(version);
  expect(replica.snapshot()).toMatchObject({
    reminders: [expect.objectContaining({ id: reminder })],
    birthdays: [expect.objectContaining({ id })],
  });
});

test.each([
  ['a creation it queued', false, false],
  ['an edit it queued', true, false],
  ['a creation a tab from before pausing queued', false, true],
  ['an edit a tab from before pausing queued', true, true],
])('a bundle from before birthdays leaves %s showing until it syncs', (_, edit, legacy) => {
  const server = applyOp(
    undefined,
    { type: 'put', id: ID, fields: fields() },
    { now: at('2026-10-11T20:00'), zone: ZONE },
  );
  const { kind: _kind, born: _born, ...old } = fields({ title: 'Water the ferns' });
  const queued: Change = JSON.parse(JSON.stringify({ opId: ulid(), op: { type: 'put', id: ID, fields: old }, at: 0 }));
  const local: Local = { replica: { version: 1, reminders: edit && server ? [server] : [] }, pending: [queued] };
  const [, adopted] = legacy ? withLegacy(local, EMPTY_LOCAL, (taken) => taken) : [undefined, local];
  const shown = new Replica(adopted.replica).view(adopted.pending, ZONE);
  expect(shown.map(({ title, kind }) => [title, kind])).toEqual([['Water the ferns', 'reminder']]);
});

test.each([
  ['one whose birthdays were complete', { birthdays: [] }],
  ['one still catching up on birthdays', {}],
])('a reply from a server from before birthdays keeps its reminders and leaves %s catching up', (_, saved) => {
  const replica = new Replica({ version: 1, reminders: [], ...saved });
  const created = applyOp(
    undefined,
    { type: 'put', id: ID, fields: fields() },
    { now: at('2026-10-11T20:00'), zone: ZONE },
  );
  const { kind: _kind, born: _born, ...old } = created ?? {};
  const reply: SyncResponse = JSON.parse(
    JSON.stringify({
      version: 2,
      reminders: [old],
      reset: false,
      theme: 'classic',
      zone: { name: ZONE, fixed: false },
      followUp: 'off',
    }),
  );
  replica.receive(reply, replica.version, replica.birthdaysSince());
  expect(replica.snapshot().reminders.map(({ id, kind }) => [id, kind])).toEqual([[ID, 'reminder']]);
  expect([replica.version, replica.birthdaysSince()]).toEqual([2, 0]);
});
