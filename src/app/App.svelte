<script lang="ts">
  import { app } from './lib/app.svelte';
  import { OPENED, isWorkerMessage } from '../browser/messages';
  import { clearNotifications } from 'declarative-web-push/client';
  import { showNudge } from '../browser/notify';
  import { claim, settle } from '../browser/seen';
  import { isSettledTag } from '../shared/notification';
  import { lateCount } from '../shared/reminder';
  import Onboarding from './components/Onboarding.svelte';
  import TitleBar from './components/TitleBar.svelte';
  import { Fallback } from './lib/fallback';
  import { installer } from './lib/install.svelte';
  import { lock } from './lib/lock.svelte';
  import { swap } from './lib/motion.svelte';
  import { ui } from './lib/ui.svelte';
  import Enroll from './screens/Enroll.svelte';
  import Birthdays from './screens/Birthdays.svelte';
  import Home from './screens/Home.svelte';
  import Install from './screens/Install.svelte';
  import Lock from './screens/Lock.svelte';
  import InstallOffer from './screens/InstallOffer.svelte';
  import Notify from './screens/Notify.svelte';
  import Settings from './screens/Settings.svelte';

  let guide = $state(installer.guide);
  let askForNotifications = $state(app.notifications === 'prompt');
  /** Set up on this device just now: once that is done, Android is offered the app. */
  let settingUp = false;
  let offerApp = $state(false);
  let screen = $state<'home' | 'settings' | 'birthdays'>('home');
  let birthday = $state<string | null>(null);
  let opening = $state<string | null>(null);

  function follow(link: URLSearchParams) {
    birthday = link.get('birthday');
    screen = link.has('settings') ? 'settings' : birthday ? 'birthdays' : 'home';
    opening = link.get('open');
  }

  const link = new URLSearchParams(location.search);
  follow(link);
  if (link.size > 0) history.replaceState(null, '', '/');

  navigator.serviceWorker?.addEventListener('message', ({ data, ports }) => {
    if (!isWorkerMessage(data) || data.kind !== 'open') return;
    follow(new URL(data.url).searchParams);
    ports[0]?.postMessage(OPENED);
  });

  function setUpDone() {
    offerApp = settingUp && installer.welcome;
    settingUp = false;
  }

  const fallback = new Fallback({
    ready: () => navigator.serviceWorker.ready.then((registration) => (content) => showNudge(registration, content)),
    claim: (data) => claim(data, Date.now(), data.reminder),
    settle,
    wait: (run, ms) => {
      const timer = setTimeout(() => void run(), ms);
      return () => clearTimeout(timer);
    },
    now: () => Date.now(),
    origin: location.origin,
    locale: navigator.language,
  });

  // A link waits for its reminder to arrive, so that one from before birthdays can still open a birthday on its screen,
  // and for any open birthday sheet to close, so it never replaces what is being typed there.
  $effect(() => {
    const target = app.reminders.find(({ id }) => id === opening);
    if (!target || ui.birthday) return;
    opening = null;
    if (target.deleted) return;
    if (target.kind === 'birthday') {
      birthday = target.id;
      screen = 'birthdays';
    } else ui.edit(target.id);
  });

  const late = $derived(lateCount(app.reminders, app.now, app.zone));

  // Pushes badge the icon as they arrive; only a replica synced in this foreground knows better than the latest push.
  $effect(() => {
    if (app.freshness !== 'synced') return;
    if ('setAppBadge' in navigator) void navigator.setAppBadge(late);
    const { reminders } = app;
    return clearNotifications(
      navigator.serviceWorker.ready,
      (tag) => app.reminders === reminders && app.freshness === 'synced' && isSettledTag(tag, reminders, Date.now()),
    );
  });

  $effect(() => {
    fallback.schedule(
      app.reminders,
      app.plannedZone,
      app.notifications === 'granted' && app.freshness !== 'catching-up',
    );
  });
</script>

<TitleBar />

{#if app.phase === 'failed'}
  <Onboarding
    title="Nudge can't open its storage"
    tagline="Your browser blocked or lost Nudge's local data. Close other Nudge windows and try again."
  >
    <button class="btn primary block" onclick={() => location.reload()}>Try again</button>
  </Onboarding>
{:else if app.phase === 'enroll'}
  {#if guide}
    <Install {guide} onContinue={() => (guide = null)} />
  {:else}
    <Enroll
      onEnrolled={() => {
        settingUp = true;
        if (!askForNotifications) setUpDone();
      }}
    />
  {/if}
{:else if app.phase === 'ready'}
  {#if lock.locked}
    <Lock />
  {:else if askForNotifications}
    <Notify
      onDone={() => {
        askForNotifications = false;
        setUpDone();
      }}
    />
  {:else if offerApp}
    <InstallOffer onDone={() => (offerApp = false)} />
  {:else if screen === 'settings'}
    <Settings onBack={() => swap(() => (screen = 'home'), 'back')} />
  {:else if screen === 'birthdays' && app.birthdays}
    <Birthdays onBack={() => swap(() => (screen = 'home'), 'back')} bind:opened={birthday} />
  {:else}
    <Home
      onSettings={() => swap(() => (screen = 'settings'), 'forward')}
      onBirthdays={() => swap(() => (screen = 'birthdays'), 'forward')}
      composing={link.has('new')}
    />
  {/if}
{/if}
