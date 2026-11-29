import {
  BIRTHDAY_TIME,
  FOLLOW_UP_SPAN_MS,
  birthdayAlerts,
  wholeDays,
  dueAt,
  instantOf,
  local,
  occurrenceAfter,
  resumed,
  type Reminder,
} from './reminder';
import { DAY_MS, HOUR_MS, MINUTE_MS, epochDay, formatLocal, fromEpochDay, toInstant, toLocal } from './time';

export const NAG_INTERVAL_MS = 5 * MINUTE_MS;
export const NAG_LIMIT = (2 * HOUR_MS) / NAG_INTERVAL_MS;

export const FOLLOW_UP_MINUTES = [15, 30, 60, 120, 180] as const;
export const FOLLOW_UP_EVERY_MINUTES = [15, 30, 60] as const;
/**
 * What a reminder that came up and is still not done does next: nothing, notify once more after so many minutes, or
 * notify every so many minutes until it is done. One setting for the instance; important reminders nag instead. Once is
 * a bare number, as it was stored and synced before follow-ups could repeat.
 */
export type FollowUpSetting =
  | 'off'
  | (typeof FOLLOW_UP_MINUTES)[number]
  | { every: (typeof FOLLOW_UP_EVERY_MINUTES)[number] };
export const DEFAULT_FOLLOW_UP: FollowUpSetting = 'off';

type Alert = 'early' | 'due' | 'snoozed' | 'nag' | 'again';

export interface Notice {
  alert: Alert;
  at: number;
  due: string;
  missed: number;
  /**
   * Where the notice sits in its occurrence, the same in every zone: its distance from the due time, or, for what a
   * snooze brings back, its instant. A follow-up's is the instant of the notice it follows with a `+`, whatever its
   * delay. With the reminder and the due wall time it names the notice wherever it is planned.
   */
  slot: string;
}

interface AlertStep {
  at: number;
  alert: Alert;
  due: string;
  slot: string;
}

type Step = { at: number; roll: string } | { at: number; resume: true } | { at: number; alerts: AlertStep[] };

const slotKey = ({ due, slot }: Pick<AlertStep, 'due' | 'slot'>) => `${due}/${slot}`;

function consumed(reminder: Reminder, step: Pick<AlertStep, 'at' | 'due' | 'slot'>): boolean {
  return step.at <= reminder.firedThrough || reminder.alsoFired.includes(slotKey(step));
}

/** A birthday's day starts at midnight. It is wished just before, and its heads-ups come at 9 PM so many days before. */
const BIRTHDAY_WISH_MS = 5 * MINUTE_MS;
const BIRTHDAY_EVENING_MS = 21 * HOUR_MS;

function lead(reminder: Reminder, minutes: number): number {
  return minutes * MINUTE_MS - (reminder.kind === 'birthday' ? BIRTHDAY_EVENING_MS : 0);
}

/** Every notice the current occurrence can have, fired or not, a snooze's included. */
function occurrenceSteps(reminder: Reminder, due: number, wall: string): AlertStep[] {
  const quietUntil = reminder.snoozedUntil ?? -Infinity;
  const comesUp = Math.max(due, quietUntil);
  const slot = (at: number) => (comesUp > due && at >= comesUp ? `@${at}` : String(at - due));
  const planned = (at: number, alert: Alert): AlertStep => ({ at, alert, due: wall, slot: slot(at) });
  return [
    ...reminder.alerts.map((minutes) => planned(due - lead(reminder, minutes), 'early')),
    reminder.kind === 'birthday'
      ? planned(due - BIRTHDAY_WISH_MS, 'due')
      : planned(comesUp, comesUp > due ? 'snoozed' : 'due'),
    ...(reminder.important
      ? Array.from({ length: NAG_LIMIT }, (_, i) => planned(comesUp + (i + 1) * NAG_INTERVAL_MS, 'nag'))
      : []),
  ];
}

function alertSteps(reminder: Reminder, due: number, wall: string): AlertStep[] {
  const quietUntil = reminder.snoozedUntil ?? -Infinity;
  const steps = occurrenceSteps(reminder, due, wall);
  const eligible = steps.filter((step) => step.at >= quietUntil && !consumed(reminder, step));
  // Flying west can push an occurrence that already notified later than now; a snooze of that notification must
  // still come back, even though it ends before the occurrence's new due time.
  const { snoozedUntil } = reminder;
  const dueStep = steps.find((step) => step.alert === 'due');
  if (snoozedUntil !== null && snoozedUntil < due && dueStep && consumed(reminder, dueStep)) {
    const snoozed: AlertStep = { at: snoozedUntil, alert: 'snoozed', due: wall, slot: `@${snoozedUntil}` };
    if (!reminder.alsoFired.includes(slotKey(snoozed))) eligible.push(snoozed);
  }
  return eligible;
}

function earlyStep(reminder: Reminder, wall: string, minutes: number, zone: string): AlertStep {
  const before = lead(reminder, minutes);
  return { at: instantOf(reminder, wall, zone) - before, alert: 'early', due: wall, slot: String(-before) };
}

// Later occurrences need their early alerts before the current one rolls over.
function upcomingEarlySteps(reminder: Reminder, due: number, zone: string): AlertStep[] {
  const quietUntil = reminder.snoozedUntil ?? -Infinity;
  return reminder.alerts.flatMap((minutes) => {
    let wall = occurrenceAfter(reminder, Math.max(due, reminder.firedThrough + lead(reminder, minutes)), zone);
    while (wall !== null && consumed(reminder, earlyStep(reminder, wall, minutes, zone))) {
      wall = occurrenceAfter(reminder, instantOf(reminder, wall, zone), zone);
    }
    const step = wall === null ? null : earlyStep(reminder, wall, minutes, zone);
    return step && step.at >= quietUntil ? [step] : [];
  });
}

/**
 * A follow-up follows the notice that last came up for the current occurrence, the due one or a snooze's, from the
 * instant it actually came up: once, or every so often from the last one until a day has passed. Its record, unlike the
 * watermarks, is never moved with the wall clock, so neither a zone move nor a change of setting can send one twice or
 * swallow one. A snooze still to end holds it back, and an important reminder nags instead.
 */
function followUpStep(reminder: Reminder, followUp: FollowUpSetting): AlertStep[] {
  const { cameUp, due, snoozedUntil, important, kind } = reminder;
  if (!cameUp || cameUp.due !== due || important || kind === 'birthday' || followUp === 'off') return [];
  if (snoozedUntil !== null && snoozedUntil > cameUp.at) return [];
  const { followedUpAt } = cameUp;
  if (typeof followUp === 'number' && followedUpAt !== null) return [];
  const minutes = typeof followUp === 'number' ? followUp : followUp.every;
  const at = (followedUpAt ?? cameUp.at) + minutes * MINUTE_MS;
  if (at > cameUp.at + FOLLOW_UP_SPAN_MS) return [];
  return [{ at, alert: 'again', due: cameUp.due, slot: `@${cameUp.at}+${at - cameUp.at}` }];
}

/**
 * A new setting applies from now on: a follow-up whose time under it has already passed is not sent late, and the
 * next of repeating ones counts from now.
 */
export function followUpFrom(reminder: Reminder, followUp: FollowUpSetting, now: number): Reminder {
  const [step] = followUpStep(reminder, followUp);
  if (!step || !reminder.cameUp || step.at > now) return reminder;
  return { ...reminder, cameUp: { ...reminder.cameUp, followedUpAt: now } };
}

// Everything planned for the earliest instant goes together, since firedThrough moving to it passes all of it: today's
// due and tomorrow's one-day alert, a nag and a later occurrence's early alert, or two later occurrences' early alerts
// can share an instant. A roll at that instant goes first, on its own, because it changes what is planned.
function earliest(reminder: Reminder, zone: string, followUp: FollowUpSetting): Step | null {
  const due = dueAt(reminder, zone);
  if (reminder.deleted || reminder.due === null || due === null) return null;
  if (reminder.paused) return reminder.paused.until === null ? null : { at: reminder.paused.until, resume: true };
  const next = occurrenceAfter(reminder, due, zone);
  const roll = next === null ? null : { at: rollAt(reminder, reminder.due, next, zone), roll: next };
  const alerts = [
    ...alertSteps(reminder, due, reminder.due),
    ...followUpStep(reminder, followUp),
    ...upcomingEarlySteps(reminder, due, zone),
  ];
  const at = Math.min(roll?.at ?? Infinity, ...alerts.map((step) => step.at));
  if (roll && roll.at === at) return roll;
  return at === Infinity ? null : { at, alerts: alerts.filter((step) => step.at === at) };
}

/** A reminder moves on when its next occurrence comes; a birthday at the end of its day, so it is today's all day. */
function rollAt(reminder: Reminder, due: string, next: string, zone: string): number {
  if (reminder.kind === 'reminder') return instantOf(reminder, next, zone);
  return toInstant({ ...fromEpochDay(epochDay(local(due)) + 1), hour: 0, minute: 0 }, zone);
}

export function nextFireAt(reminder: Reminder, zone: string, followUp: FollowUpSetting): number | null {
  return earliest(reminder, zone, followUp)?.at ?? null;
}

// A late run sends at most one notice per occurrence (the latest step), not a burst, and only for occurrences that are
// still current or upcoming; ones it rolled past are not announced.
export function fire(
  reminder: Reminder,
  now: number,
  zone: string,
  followUp: FollowUpSetting,
): { reminder: Reminder; notices: Notice[] } {
  let current = { ...reminder };
  const latest = new Map<string, Notice>();
  for (let step = earliest(current, zone, followUp); step && step.at <= now; step = earliest(current, zone, followUp)) {
    if ('resume' in step) {
      current = resumed(current, step.at, zone);
      continue;
    }
    if ('roll' in step) {
      current.due = step.roll;
      current.missed += 1;
      current.revision += 1;
      if (current.snoozedUntil !== null && current.snoozedUntil <= step.at) current.snoozedUntil = null;
      continue;
    }
    const consumesSnooze = step.at <= current.firedThrough || step.alerts.some(({ alert }) => alert === 'due');
    if (consumesSnooze && current.snoozedUntil !== null && current.snoozedUntil <= step.at) current.snoozedUntil = null;
    current.firedThrough = Math.max(current.firedThrough, step.at);
    current.revision += 1;
    for (const { alert, at, due, slot } of step.alerts) {
      latest.set(due, { alert, at, due, slot, missed: current.missed });
      if (due === current.due) current.cameUp = cameUpAfter(current.cameUp, alert, due, at);
    }
  }
  const live = current.due;
  const notices = [...latest.values()].filter((notice) => live !== null && notice.due >= live);
  return { reminder: current, notices };
}

function cameUpAfter(cameUp: Reminder['cameUp'], alert: Alert, due: string, at: number): Reminder['cameUp'] {
  if (alert === 'due' || alert === 'snoozed') return { due, at, followedUpAt: null };
  return alert === 'again' && cameUp ? { ...cameUp, followedUpAt: at } : cameUp;
}

const MOVE_REACH_MS = DAY_MS;

/** The current occurrence's notices and later occurrences' early alerts, whose instants in `zone` reach up to `until`. */
function plannable(reminder: Reminder, zone: string, until: number): AlertStep[] {
  const due = dueAt(reminder, zone);
  if (reminder.due === null || due === null) return [];
  const steps = occurrenceSteps(reminder, due, reminder.due);
  const { snoozedUntil } = reminder;
  if (snoozedUntil !== null)
    steps.push({ at: snoozedUntil, alert: 'snoozed', due: reminder.due, slot: `@${snoozedUntil}` });
  const longest = Math.max(0, ...reminder.alerts.map((minutes) => lead(reminder, minutes)));
  let wall = longest > 0 ? occurrenceAfter(reminder, due, zone) : null;
  while (wall !== null && instantOf(reminder, wall, zone) - longest <= until) {
    const later = wall;
    steps.push(...reminder.alerts.map((minutes) => earlyStep(reminder, later, minutes, zone)));
    wall = occurrenceAfter(reminder, instantOf(reminder, later, zone), zone);
  }
  return steps;
}

/**
 * A floating reminder keeps its wall times when the zone changes, so what it has fired must move with them: otherwise
 * flying west re-fires a notice and flying east skips one. Notices of different occurrences can move by different
 * amounts across a daylight saving change, so no one instant can mark them all; each notice near the move keeps
 * whether it fired, as a watermark just below the first one that has not and the names of any fired ones above it.
 * What the fallback keeps quiet stays quiet, at the cost of a few notices it no longer backs up. A pause's start and
 * end are wall times, like the occurrences they bound, so they keep those.
 */
export function movedZone(reminder: Reminder, from: string, to: string): Reminder {
  const shift = (dueAt(reminder, to) ?? 0) - (dueAt(reminder, from) ?? 0);
  const before = (step: AlertStep) =>
    step.slot.startsWith('@') ? step.at : instantOf(reminder, step.due, from) + Number(step.slot);
  const near = (watermark: number) =>
    plannable(reminder, to, watermark + MOVE_REACH_MS).filter((step) => step.at >= watermark - MOVE_REACH_MS);
  const around = reminder.firedThrough + shift;
  const firedBefore = (step: AlertStep) => consumed(reminder, { ...step, at: before(step) });
  const steps = near(around);
  const firedThrough = Math.min(around, ...steps.filter((step) => !firedBefore(step)).map((step) => step.at - 1));
  const alsoFired = steps.filter((step) => firedBefore(step) && step.at > firedThrough).map(slotKey);
  const quiet = near(reminder.quietThrough + shift).filter((step) => before(step) <= reminder.quietThrough);
  const quietThrough = Math.max(reminder.quietThrough + shift, ...quiet.map((step) => step.at));
  return { ...reminder, firedThrough, alsoFired, quietThrough, paused: movedPause(reminder.paused, from, to) };
}

const midnight = (wall: string) => formatLocal({ ...local(wall), ...BIRTHDAY_TIME });

/**
 * Birthdays used to come at 9:00 on the day, with heads-ups so many minutes before it. Moved to the times above, with
 * heads-ups in whole days, each notice of the current occurrence keeps whether it came, so none comes twice, and one
 * still to come comes late if its new time has passed.
 */
export function retimed(reminder: Reminder, zone: string): Reminder {
  const { due: wall } = reminder;
  const alerts = birthdayAlerts(reminder.alerts);
  if (wall === null) return { ...reminder, start: midnight(reminder.start), alerts };
  const moved = { ...reminder, start: midnight(reminder.start), due: midnight(wall), alerts };
  const was = instantOf(reminder, wall, zone);
  const cameAt = (at: number) => consumed(reminder, { at, due: wall, slot: String(at - was) });
  // A heads-up rounded together from several came if any of them did.
  const came = [
    ...alerts.map((days) =>
      reminder.alerts.some((minutes) => wholeDays(minutes) === days && cameAt(was - minutes * MINUTE_MS)),
    ),
    cameAt(was),
  ];
  const steps = occurrenceSteps(moved, instantOf(moved, moved.due, zone), moved.due);
  const fired = steps.filter((_, i) => came[i]);
  const firedThrough = Math.min(
    Math.max(reminder.firedThrough, ...fired.map((step) => step.at)),
    ...steps.filter((_, i) => !came[i]).map((step) => step.at - 1),
  );
  return { ...moved, firedThrough, alsoFired: fired.filter((step) => step.at > firedThrough).map(slotKey) };
}

function movedWall(instant: number, kept: string | undefined, from: string, to: string) {
  const wall = kept ?? formatLocal(toLocal(instant, from));
  return { instant: toInstant(local(wall), to) + (instant % MINUTE_MS), wall };
}

function movedPause(paused: Reminder['paused'], from: string, to: string): Reminder['paused'] {
  if (!paused) return null;
  const start = movedWall(paused.at, paused.atWall, from, to);
  const end = paused.until === null ? null : movedWall(paused.until, paused.untilWall, from, to);
  return { at: start.instant, atWall: start.wall, until: end?.instant ?? null, untilWall: end?.wall };
}
