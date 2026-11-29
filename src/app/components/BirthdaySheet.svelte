<script lang="ts">
  import { untrack } from 'svelte';
  import { LIMITS, parseFields } from '../../shared/input';
  import { BIRTHDAY_HEADS_UP, BIRTHDAY_TIME, local, type Reminder } from '../../shared/reminder';
  import { daysInMonth, epochDay, formatLocal, toLocal } from '../../shared/time';
  import { ulid } from '../../shared/ulid';
  import { remove } from '../lib/actions';
  import { app } from '../lib/app.svelte';
  import { alertLabel, calendarLabel } from '../lib/format';
  import { toasts } from '../lib/toasts.svelte';
  import { ui } from '../lib/ui.svelte';
  import Sheet from './Sheet.svelte';
  import Select from './Select.svelte';

  let { birthday, onClose }: { birthday: Reminder | undefined; onClose: () => void } = $props();

  const HEADS_UP = [[], [24 * 60], [3 * 24 * 60], [BIRTHDAY_HEADS_UP]];
  const headsUpLabel = (alerts: number[]) =>
    alerts.length === 0 ? 'Off' : `${alerts.map(alertLabel).join(', ')} before`;
  const NO_YEAR = 'none';
  /** Any leap year, so that February has its 29th. */
  const LEAP_YEAR = 2000;

  const id = untrack(() => birthday?.id ?? ulid());
  const today = toLocal(app.now, app.zone);
  const original = untrack(() => (birthday ? local(birthday.start) : today));
  let title = $state(untrack(() => birthday?.title ?? ''));
  let month = $state(String(original.month));
  let day = $state(String(original.day));
  let year = $state(untrack(() => String(birthday?.born ?? NO_YEAR)));
  const chosen = untrack(() => birthday?.alerts ?? [BIRTHDAY_HEADS_UP]);
  let headsUp = $state(chosen.join());

  const months = Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1),
    label: calendarLabel(epochDay({ year: LEAP_YEAR, month: index + 1, day: 1 }), 'monthName'),
  }));
  const years = [
    { value: NO_YEAR, label: 'None' },
    ...Array.from({ length: today.year - 1899 }, (_, index) => String(today.year - index)).map((value) => ({
      value,
      label: value,
    })),
  ];
  const days = $derived(
    Array.from({ length: daysInMonth(LEAP_YEAR, Number(month)) }, (_, index) => ({
      value: String(index + 1),
      label: String(index + 1),
    })),
  );
  // A heads-up set through the agent API may be none of these, and stays on offer.
  const headsUpOptions = [
    ...HEADS_UP,
    ...(HEADS_UP.some((alerts) => alerts.join() === chosen.join()) ? [] : [chosen]),
  ].map((alerts) => ({ value: alerts.join(), label: headsUpLabel(alerts) }));

  const fields = $derived(
    parseFields({
      kind: 'birthday',
      title,
      notes: birthday?.notes ?? '',
      start: formatLocal({ year: LEAP_YEAR, month: Number(month), day: Number(day), ...BIRTHDAY_TIME }),
      zone: null,
      repeat: null,
      important: false,
      alerts: headsUp === '' ? [] : headsUp.split(',').map(Number),
      born: year === NO_YEAR ? null : Number(year),
    }),
  );

  const leapDayInOtherYear = $derived(
    month === '2' && day === '29' && year !== NO_YEAR && daysInMonth(Number(year), 2) < 29,
  );

  $effect(() => {
    ui.birthday = true;
    return () => (ui.birthday = false);
  });

  function pickMonth(value: string) {
    month = value;
    day = String(Math.min(Number(day), daysInMonth(LEAP_YEAR, Number(value))));
  }

  async function save() {
    if (!fields) return;
    await app.apply({ type: 'put', id, fields });
    if (birthday) toasts.show('Saved');
    onClose();
  }
</script>

<Sheet label={birthday ? `Edit ${birthday.title}` : 'Add a birthday'} {onClose}>
  <nav>
    <button class="link quiet press" onclick={onClose}>Cancel</button>
    <button class="link press" onclick={save} disabled={fields === null}>Save</button>
  </nav>

  <input class="bare heading" bind:value={title} maxlength={LIMITS.title} aria-label="Name" placeholder="Name" />

  <div class="group">
    <div class="field date">
      <span id="birthday-date">Birthday</span>
      <Select value={month} options={months} labelledby="birthday-date" onSelect={pickMonth} />
      <Select value={day} options={days} labelledby="birthday-date" onSelect={(value) => (day = value)} />
    </div>
    <div class="field choice">
      <span id="birthday-year"
        >Year<small>{leapDayInOtherYear ? 'February 29 needs a leap year' : 'Optional, for the age'}</small></span
      >
      <Select value={year} options={years} labelledby="birthday-year" onSelect={(value) => (year = value)} />
    </div>
    <div class="field choice">
      <span id="birthday-heads-up">Heads-up</span>
      <Select
        value={headsUp}
        options={headsUpOptions}
        labelledby="birthday-heads-up"
        onSelect={(value) => (headsUp = value)}
      />
    </div>
  </div>

  {#if birthday}
    <button class="link delete" onclick={() => void remove(birthday).then(onClose)}>Delete</button>
  {/if}
</Sheet>

<style>
  nav {
    display: flex;
    justify-content: space-between;
    padding: 2px 0 10px;
  }

  input {
    margin-bottom: 16px;
  }

  .date {
    gap: 6px;
  }

  .date span {
    flex: 1;
  }

  .delete {
    display: block;
    width: 100%;
    margin-top: 16px;
    padding: 12px;
    font-size: 14px;
  }
</style>
