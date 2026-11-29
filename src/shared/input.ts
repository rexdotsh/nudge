import type { Op } from './ops';
import { FOLLOW_UP_EVERY_MINUTES, FOLLOW_UP_MINUTES, type FollowUpSetting } from './fire';
import { BIRTHDAY_TIME, KINDS, birthdayAlerts, type ReminderFields, type Repeat } from './reminder';
import { RuleError, parseRule, type Rule } from './rrule';
import { formatLocal, isRealDate, isTimeZone, parseLocal } from './time';
import { isUlid } from './ulid';
import { isInteger, isRecord, isText } from './validate';

export const LIMITS = {
  title: 200,
  notes: 4000,
  alerts: 5,
  alertMinutes: 60 * 24 * 28,
} as const;

function countsFromCompletion(rule: Rule): boolean {
  const parts = [rule.byMonth, rule.byMonthDay, rule.byDay, rule.byHour, rule.byMinute, rule.bySetPos];
  return parts.every((part) => part.length === 0) && rule.count === null && rule.until === null;
}

export function isRepeat(value: unknown): value is Repeat {
  if (!isRecord(value) || !isText(value.rule, 500, 1)) return false;
  const { rule: text, anchor } = value;
  if (anchor !== 'schedule' && anchor !== 'completion') return false;
  try {
    const rule = parseRule(text);
    return anchor === 'schedule' || countsFromCompletion(rule);
  } catch (error) {
    if (error instanceof RuleError) return false;
    throw error;
  }
}

function isAlerts(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length <= LIMITS.alerts &&
    value.every((minutes) => isInteger(minutes, 1, LIMITS.alertMinutes)) &&
    new Set(value).size === value.length
  );
}

export function parseFollowUpSetting(value: unknown): FollowUpSetting | null {
  if (value === 'off') return value;
  if (isRecord(value)) {
    const every = FOLLOW_UP_EVERY_MINUTES.find((minutes) => minutes === value.every);
    return every === undefined ? null : { every };
  }
  return FOLLOW_UP_MINUTES.find((minutes) => minutes === value) ?? null;
}

/** A year to put a birthday without one in, a leap year so that February 29 is a date in it. */
const ANY_YEAR = 2000;

/**
 * A birthday is a yearly rule at the start of the day of `start`'s month and day, in the instance zone, with heads-ups
 * whole days before (rounded up, for apps from before that). February 29 takes the last day of February, so it comes on the 28th in other years.
 */
function birthday(fields: ReminderFields): ReminderFields | null {
  const { month, day } = parseLocal(fields.start) ?? { month: 0, day: 0 };
  const date = { year: fields.born ?? ANY_YEAR, month, day };
  if (!isRealDate(date)) return null;
  const monthDay = month === 2 && day === 29 ? -1 : day;
  return {
    ...fields,
    start: formatLocal({ ...date, ...BIRTHDAY_TIME }),
    zone: null,
    repeat: { rule: `FREQ=YEARLY;BYMONTH=${month};BYMONTHDAY=${monthDay}`, anchor: 'schedule' },
    important: false,
    alerts: birthdayAlerts(fields.alerts),
  };
}

export function parseFields(value: unknown): ReminderFields | null {
  if (!isRecord(value)) return null;
  const { title, notes, start, zone, repeat, important, alerts } = value;
  // Bundles from before birthdays leave both out.
  const kind = KINDS.find((known) => known === (value.kind ?? 'reminder'));
  const born = value.born ?? null;
  if (
    kind === undefined ||
    !(born === null || (kind === 'birthday' && isInteger(born, 1900, 9999))) ||
    !isText(title, LIMITS.title) ||
    title.trim() === '' ||
    !isText(notes, LIMITS.notes) ||
    !isText(start, 16) ||
    !parseLocal(start) ||
    !(zone === null || (isText(zone, 64) && isTimeZone(zone))) ||
    !(repeat === null || isRepeat(repeat)) ||
    typeof important !== 'boolean' ||
    !isAlerts(alerts)
  ) {
    return null;
  }
  const fields: ReminderFields = {
    kind,
    title: title.trim(),
    notes,
    start,
    zone,
    repeat: repeat && { rule: repeat.rule, anchor: repeat.anchor },
    important,
    alerts: alerts.toSorted((a, b) => a - b),
    born,
  };
  return kind === 'birthday' ? birthday(fields) : fields;
}

export function parseOp(value: unknown): Op | null {
  if (!isRecord(value) || !isUlid(value.id)) return null;
  const { id, type, due } = value;
  const occurrence = isText(due, 16) && parseLocal(due) ? due : null;
  const revision = isInteger(value.revision, 1, Number.MAX_SAFE_INTEGER) ? value.revision : null;
  switch (type) {
    case 'put': {
      const fields = parseFields(value.fields);
      return fields === null ? null : { type, id, fields };
    }
    case 'complete':
    case 'skip':
      return occurrence === null ? null : { type, id, due: occurrence };
    case 'reopen':
      return occurrence !== null && revision !== null ? { type, id, due: occurrence, revision } : null;
    case 'unpause':
      return revision === null ? null : { type, id, revision };
    case 'snooze':
      return occurrence && isInteger(value.until, 0, 8.64e15)
        ? { type, id, due: occurrence, until: value.until }
        : null;
    case 'pause':
      return value.until === null || isInteger(value.until, 0, 8.64e15) ? { type, id, until: value.until } : null;
    case 'resume':
    case 'delete':
    case 'restore':
      return { type, id };
    default:
      return null;
  }
}
