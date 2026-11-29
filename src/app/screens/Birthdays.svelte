<script lang="ts">
  import { local } from '../../shared/reminder';
  import { epochDay } from '../../shared/time';
  import BirthdaySheet from '../components/BirthdaySheet.svelte';
  import Icon from '../components/Icon.svelte';
  import Toast from '../components/Toast.svelte';
  import { app } from '../lib/app.svelte';
  import { upcoming } from '../lib/birthdays';
  import { closeOnBack } from '../lib/close';
  import { calendarLabel } from '../lib/format';
  import { composing } from '../lib/shortcuts';
  import { ui } from '../lib/ui.svelte';

  let { onBack, opened = $bindable() }: { onBack: () => void; opened: string | null } = $props();

  const SOON_DAYS = 30;

  const all = $derived(upcoming(app.reminders, app.now, app.zone));
  const sections = $derived([
    { label: null, birthdays: all.filter(({ days }) => days === 0) },
    { label: 'Soon', birthdays: all.filter(({ days }) => days > 0 && days <= SOON_DAYS) },
    { label: 'Later', birthdays: all.filter(({ days }) => days < 0 || days > SOON_DAYS) },
  ]);
  const editing = $derived(all.find(({ birthday }) => birthday.id === opened)?.birthday);
  let adding = $state(false);

  const inDays = (days: number) => (days === 1 ? 'tomorrow' : `in ${days} days`);

  $effect(() => {
    ui.birthday = editing !== undefined || adding;
    return () => (ui.birthday = false);
  });

  // An open sheet handles its own close request, so one Escape or back closes only the sheet.
  $effect(() => {
    if (!editing && !adding) return closeOnBack(onBack);
  });

  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || editing || adding || composing(event)) return;
    event.preventDefault();
    onBack();
  }
</script>

<svelte:window onkeydown={escape} />

<div class="page birthdays">
  <header>
    <button class="back press" onclick={onBack}><Icon name="arrowLeft" size={18} />Back</button>
    <div class="title">
      <h1 class="heading large">Birthdays</h1>
      <button class="link press add" onclick={() => (adding = true)}><Icon name="plus" size={16} />Add</button>
    </div>
  </header>

  {#if all.length === 0}
    <p class="empty">Add someone's birthday to hear about it on the day.</p>
  {/if}

  {#each sections as { label, birthdays } (label)}
    {#if birthdays.length > 0}
      {#if label}<h2 class="label">{label}</h2>{/if}
      <div class="group">
        {#each birthdays as entry (entry.birthday.id)}
          {@const { birthday, next, days } = entry}
          <button class="field choice" onclick={() => (opened = birthday.id)}>
            {#if days === 0}
              <span>{birthday.title}</span>
              <span class="value today"
                >today{#if entry.turns !== null}{` · turns ${entry.turns}`}{/if}</span
              >
            {:else}
              <span
                >{birthday.title}{#if entry.turns !== null}<small>turns {entry.turns}</small>{/if}</span
              >
              {#if label === 'Soon'}
                <span class="value">{calendarLabel(epochDay(next), 'date')}<small>{inDays(days)}</small></span>
              {:else}
                <span class="value">{calendarLabel(epochDay(local(birthday.start)), 'dayMonth')}</span>
              {/if}
            {/if}
          </button>
        {/each}
      </div>
    {/if}
  {/each}
</div>
{#if editing || adding}
  {#key editing?.id}
    <BirthdaySheet
      birthday={editing}
      onClose={() => {
        opened = null;
        adding = false;
      }}
    />
  {/key}
{/if}
<Toast />

<style>
  .back {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 40px;
    margin-left: -4px;
    color: var(--ink-2);
  }

  .title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 8px;
  }

  .add {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 40px;
  }

  h2 {
    margin: 26px 2px 8px;
  }

  .group {
    margin-top: 20px;
  }

  h2 + .group {
    margin-top: 0;
  }

  .value.today {
    color: var(--accent);
    font-weight: 600;
  }

  .empty {
    margin: 20px 2px;
    color: var(--muted);
  }
</style>
