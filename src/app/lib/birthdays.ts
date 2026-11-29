import { firstDue, local, type Reminder } from '../../shared/reminder';
import { epochDay, toLocal, type LocalDate } from '../../shared/time';

export interface Upcoming {
  birthday: Reminder;
  /** The day it is next celebrated, February 28 for a February 29 birthday in other years. */
  next: LocalDate;
  days: number;
  turns: number | null;
}

/** Birthdays in the order they come up, from the clock rather than a `due` that may be from before midnight. */
export function upcoming(reminders: readonly Reminder[], now: number, zone: string): Upcoming[] {
  const today = epochDay(toLocal(now, zone));
  return reminders
    .flatMap((birthday) => {
      const due = birthday.kind === 'birthday' && !birthday.deleted ? firstDue(birthday, now, zone) : null;
      if (due === null) return [];
      const next = local(due);
      const turns = birthday.born === null ? null : next.year - birthday.born;
      return [{ birthday, next, days: epochDay(next) - today, turns }];
    })
    .toSorted((a, b) => a.days - b.days || a.birthday.title.localeCompare(b.birthday.title));
}
