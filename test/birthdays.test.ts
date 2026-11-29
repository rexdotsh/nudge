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

const DAY = 24 * 60;
const WEEK = 7 * DAY;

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
  test.each<[string, Partial<ReminderFields>, string, string, string[], string, string, string?]>([
    [
      'it is wished at 23:55 the night before, with a heads-up at 21:00 the evening before',
      { start: '2000-03-20T00:00', alerts: [DAY] },
      '2026-03-01T12:00',
      '2026-03-21T12:00',
      ['early 2026-03-19T21:00', 'due 2026-03-19T23:55'],
      '2026-03-20T00:00',
      '2027-03-20T00:00',
    ],
    [
      'January 1 is wished on December 31',
      { start: '2000-01-01T00:00', alerts: [3 * DAY] },
      '2026-12-01T12:00',
      '2027-01-02T12:00',
      ['early 2026-12-29T21:00', 'due 2026-12-31T23:55'],
      '2027-01-01T00:00',
      '2028-01-01T00:00',
    ],
    [
      'a heads-up a week before January 3 comes in December',
      { start: '2000-01-03T00:00' },
      '2026-12-01T12:00',
      '2027-01-04T12:00',
      ['early 2026-12-27T21:00', 'due 2027-01-02T23:55'],
      '2027-01-03T00:00',
      '2028-01-03T00:00',
    ],
    [
      'February 29 is on the 28th in other years',
      { start: '2000-02-29T00:00' },
      '2027-01-10T12:00',
      '2028-03-01T12:00',
      ['early 2027-02-21T21:00', 'due 2027-02-27T23:55', 'early 2028-02-22T21:00', 'due 2028-02-28T23:55'],
      '2027-02-28T00:00',
      '2029-02-28T00:00',
    ],
    [
      'added the night before after its heads-up is still wished, without a late heads-up',
      { start: '2000-03-20T00:00' },
      '2026-03-19T22:00',
      '2026-03-21T12:00',
      ['due 2026-03-19T23:55'],
      '2026-03-20T00:00',
      '2027-03-20T00:00',
    ],
    [
      'added on the day is today’s, and is wished next year',
      { start: '2000-03-20T00:00' },
      '2026-03-20T10:00',
      '2027-03-20T23:59',
      ['early 2027-03-13T21:00', 'due 2027-03-19T23:55'],
      '2026-03-20T00:00',
      '2027-03-20T00:00',
    ],
    [
      'where its midnight does not exist, it is still wished at 23:55',
      { start: '2000-09-06T00:00' },
      '2026-08-01T12:00',
      '2026-09-07T12:00',
      ['early 2026-08-30T21:00', 'due 2026-09-05T23:55'],
      '2026-09-06T01:00',
      '2027-09-06T00:00',
      'America/Santiago',
    ],
  ])('%s', (_, overrides, created, until, notices, firstDue, dueAfter, zone = ZONE) => {
    const made = birthday(overrides, created, zone);
    expect(made.due).toBe(firstDue);
    expect(sent(made, until, zone)).toEqual({ reminder: expect.objectContaining({ due: dueAfter }), notices });
  });

  test.each([
    ['Asia/Kolkata', '2000-03-20T00:00', '2026-03-20T23:59', '2026-03-21T00:00'],
    // A 25-hour day, as clocks go back.
    ['America/New_York', '2000-11-01T00:00', '2026-11-01T23:59', '2026-11-02T00:00'],
    // Clocks there go from 00:00 straight to 01:00, so the day ends at 01:00.
    ['America/Santiago', '2000-09-05T00:00', '2026-09-05T23:59', '2026-09-06T00:00'],
  ])('in %s it is today’s birthday until the day ends, then it moves on once', (zone, start, last, end) => {
    const made = birthday({ start, alerts: [] }, '2026-01-01T12:00', zone);
    const day = made.due;
    const { reminder, notices } = sent(made, last, zone);
    expect([reminder.due, notices.length, nextFireAt(reminder, zone, 'off')]).toEqual([day, 1, at(end, zone)]);
    const after = sent(reminder, `${end.slice(0, 10)}T23:00`, zone);
    expect(after.reminder.due?.slice(0, 10)).toBe(`${Number(day?.slice(0, 4)) + 1}${day?.slice(4, 10)}`);
    expect(after.notices).toEqual([]);
  });

  test.each([
    ['west after it was wished', 'Asia/Kolkata', 'America/Los_Angeles', '2026-03-20T01:00', 1],
    ['east past the end of its day', 'America/Los_Angeles', 'Asia/Tokyo', '2026-03-20T10:00', 1],
    [
      'east to where its wish has passed, before it was wished',
      'America/Los_Angeles',
      'Asia/Tokyo',
      '2026-03-19T20:00',
      1,
    ],
  ])('moving %s, it is wished once and moves on to next year', (_, from, to, moved, wished) => {
    const before = sent(birthday({ start: '2000-03-20T00:00', alerts: [] }, '2026-03-01T12:00', from), moved, from);
    const after = fireThrough(movedZone(before.reminder, from, to), at('2026-03-22T12:00', to), to, 'off');
    expect(before.notices.length + after.notices.length).toBe(wished);
    expect(after.reminder.due).toBe('2027-03-20T00:00');
  });

  test('a birthday is never late, never nags and is never followed up', () => {
    const made = birthday({ start: '2000-03-20T00:00', important: true }, '2026-03-01T12:00');
    const { reminder, notices } = sent(made, '2026-03-20T23:00', ZONE, { every: 15 });
    expect(notices).toEqual(['early 2026-03-13T21:00', 'due 2026-03-19T23:55']);
    expect([reminder.important, isLate(reminder, at('2026-03-20T12:00'), ZONE)]).toEqual([false, false]);
    expect(lateCount([reminder], at('2026-03-20T12:00'), ZONE)).toBe(0);
  });
});

const riya = () => birthday({ start: '2000-03-20T00:00' }, '2026-03-01T12:00');

// A replica that has not synced since midnight still holds yesterday's due.
test.each<[string, string, string, number, number]>([
  ['on the day, after it notified', '2026-03-20T23:00', '2026-03-20', 0, 26],
  ['the day after, before a sync rolls it', '2026-03-21T00:30', '2027-03-20', 364, 27],
  ['a year later, never synced', '2027-03-15T12:00', '2027-03-20', 5, 27],
  ['on the day a year later', '2027-03-20T08:00', '2027-03-20', 0, 27],
])('the app counts down to a birthday from the clock: %s', (_, now, next, days, turns) => {
  const cached = birthday({ start: '2000-03-20T00:00', born: 2000 }, '2026-03-01T12:00');
  const [entry] = upcoming([cached], at(now), ZONE);
  expect(entry && { next: formatDate(entry.next), days: entry.days, turns: entry.turns }).toEqual({
    next,
    days,
    turns,
  });
});

describe('changing a birthday', () => {
  const clock = { now: at('2026-03-20T10:00'), zone: ZONE };
  const due = '2026-03-20T00:00';

  test.each<[string, Op]>([
    ['complete', { type: 'complete', id: ID, due }],
    ['skip', { type: 'skip', id: ID, due }],
    ['snooze', { type: 'snooze', id: ID, due, until: clock.now + 60_000 }],
    ['pause', { type: 'pause', id: ID, until: null }],
    ['reopen', { type: 'reopen', id: ID, due, revision: 1 }],
    ['turn into a reminder', { type: 'put', id: ID, fields: { ...riya(), kind: 'reminder' } }],
    [
      'give a year still to come',
      { type: 'put', id: ID, fields: { ...riya(), born: 2027, start: '2027-03-20T00:00' } },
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
      'takes the month and day of start, at midnight in the instance zone, without a year',
      { start: '2031-07-04T18:30', zone: 'Europe/London', repeat: null, important: true },
      {
        start: '2000-07-04T00:00',
        zone: null,
        repeat: { rule: 'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=4', anchor: 'schedule' },
      },
    ],
    [
      'puts the year of birth in start',
      { start: '2028-02-29T09:00', born: 1996 },
      { start: '1996-02-29T00:00', repeat: { rule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', anchor: 'schedule' } },
    ],
    ['refuses February 29 of a year without it', { start: '2000-02-29T09:00', born: 1997 }, null],
    ['refuses a year that is not a whole number', { born: 1990.5 }, null],
    ['rounds an older app’s heads-up up to whole days', { alerts: [60, DAY, DAY + 60] }, { alerts: [DAY, 2 * DAY] }],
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

  // The harness starts at 07:30 in its zone, on October 12; the birthday is the next day.
  const WISH = at('2026-10-12T23:55');
  const DAY_OF = '2026-10-13T00:00';

  async function setUp(start = '2000-10-13T00:00') {
    const { deviceId } = await h.ok('setup', { code: SETUP_CODE, device: device('iPhone') });
    await h.ok('subscribe', keys(1), deviceId);
    const id = ulid(h.state.now);
    const parsed = parseFields(fields({ kind: 'birthday', title: 'Riya', start, alerts: [WEEK] }));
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
        h.state.now = WISH + 60_000;
        await choose(deviceId, true);
      },
      0,
    ],
    [
      'they are turned on after its time, before its alarm has run',
      async (deviceId) => {
        h.state.now = WISH + 60_000;
        await choose(deviceId, true);
      },
      0,
    ],
  ])('a birthday notifies only while birthdays are on: %s', async (_, change, pushes) => {
    const { deviceId } = await setUp();
    await change(deviceId);
    await h.runAlarmsThrough(at('2026-10-14T12:00'));
    expect(new Set(h.state.pushes.map(({ message }) => message.notification.data.fire)).size).toBe(pushes);
    expect(h.state.alarm).toBe(at('2027-10-06T21:00'));
  });

  test('turning birthdays off stops one being resent, and a replayed or older choice does not undo a newer one', async () => {
    const { deviceId, id } = await setUp();
    const on = { id: ulid(), at: h.state.now };
    expect((await choose(deviceId, true, on)).birthdays).toBe(true);
    h.state.status = () => 503;
    await h.runAlarm();
    expect(h.state.pushes.at(-1)?.message.notification.data.fire).toBe(fireId(id, { at: WISH, due: DAY_OF }));
    expect(h.state.alarm).toBeLessThan(at('2026-10-13T00:00'));
    h.state.now += 60_000;
    expect((await choose(deviceId, false)).birthdays).toBe(false);
    expect((await choose(deviceId, true, on)).birthdays).toBe(false);
    const sentBefore = h.state.pushes.length;
    h.state.status = () => 201;
    await h.runAlarmsThrough(at('2026-10-14T12:00'));
    expect(h.state.pushes.length).toBe(sentBefore);
  });

  // Birthdays saved before they were wished at midnight came at 9:00 on the day, a week's heads-up at 9:00 too.
  test.each<[string, string, string, string, string[], Partial<{ old: number[]; kept: number[]; failing: true }>]>([
    [
      'before anything came',
      '2026-10-12T07:30',
      '2026-10-12T08:00',
      '2026-10-13T09:00',
      ['2026-10-13T21:00 Riya’s birthday is in a week', '2026-10-19T23:55 Riya’s birthday at midnight 🎂'],
      {},
    ],
    [
      'after the heads-up came, on its day',
      '2026-10-13T09:00',
      '2026-10-13T12:00',
      '2026-10-20T09:00',
      ['2026-10-19T23:55 Riya’s birthday at midnight 🎂'],
      {},
    ],
    [
      'past its new time, before 9:00 on the day',
      '2026-10-13T09:00',
      '2026-10-20T05:00',
      '2026-10-20T09:00',
      ['2026-10-20T05:00 Riya’s birthday at midnight 🎂'],
      {},
    ],
    ['after 9:00 on the day', '2026-10-20T09:00', '2026-10-20T12:00', '2026-10-21T00:00', [], {}],
    [
      'with its alarm failing to re-arm, at the next start',
      '2026-10-13T09:00',
      '2026-10-13T12:00',
      '2026-10-20T09:00',
      ['2026-10-19T23:55 Riya’s birthday at midnight 🎂'],
      { failing: true },
    ],
    [
      'after an hour’s heads-up came on the day, rounding it up to a day',
      '2026-10-20T08:00',
      '2026-10-20T08:30',
      '2026-10-20T09:00',
      ['2026-10-20T08:30 Riya’s birthday at midnight 🎂'],
      { old: [60], kept: [DAY] },
    ],
  ])('an old birthday moved %s comes once at each new time', async (_, firedThrough, moved, wake, expected, row) => {
    const { old = [WEEK], kept = [WEEK], failing = false } = row;
    const { deviceId, id } = await setUp('2000-10-20T00:00');
    await choose(deviceId, true);
    h.db.run(
      `UPDATE reminders SET fire_at = ?, data = json_set(data, '$.start', '2000-10-20T09:00', '$.due',
         '2026-10-20T09:00', '$.firedThrough', ?, '$.alerts', json(?)) WHERE id = ?`,
      [at(wake), at(firedThrough), JSON.stringify(old), id],
    );
    h.state.alarm = at(wake);
    h.state.now = at(moved);
    const { version } = await h.ok('sync', { since: 0, zone: ZONE, changes: [] }, deviceId);
    h.restart();
    if (failing) {
      h.state.failAlarm = true;
      expect(await h.nudge.start().catch((error: unknown) => error)).toBeInstanceOf(Error);
      h.state.failAlarm = false;
      h.restart();
    }
    await h.nudge.start();
    // An alarm set in the past goes off at once.
    h.state.alarm = Math.max(h.state.alarm ?? 0, h.state.now);
    const came = new Map<string, string>();
    await h.runAlarmsThrough(at('2026-10-21T12:00'), async (pushes) => {
      for (const { message } of pushes) {
        const { title, data } = message.notification;
        if (!came.has(data.fire)) came.set(data.fire, `${formatLocal(toLocal(h.state.now, ZONE))} ${title}`);
      }
    });
    expect([...came.values()]).toEqual(expected.map((push) => push.replaceAll('’', "'")));
    const { reminders } = await h.ok(
      'sync',
      { since: version, zone: ZONE, changes: [], birthdaysSince: version },
      deviceId,
    );
    expect(reminders.map(({ start, due, alerts }) => [start, due, alerts])).toEqual([
      ['2000-10-20T00:00', '2027-10-20T00:00', kept],
    ]);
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
