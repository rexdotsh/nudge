<script lang="ts">
  import PinPad from '../components/PinPad.svelte';
  import { app } from '../lib/app.svelte';
  import { lock } from '../lib/lock.svelte';

  let message = $state('');
  let forgetting = $state(false);

  async function enter(pin: string) {
    const right = await lock.unlock(pin);
    message = right ? '' : 'Wrong PIN';
    return right;
  }

  async function forget() {
    const sure = confirm(
      'Forgot your PIN? Nudge will sign out this device and remove its data here. Your reminders stay safe. To use Nudge here again, enter a code from Add a device on another device, or your setup code.',
    );
    if (!sure) return;
    forgetting = true;
    if (await app.forget()) return;
    forgetting = false;
    message = "Some changes haven't reached Nudge yet. Connect to the internet first, so they aren't lost.";
  }
</script>

<main class="lock-screen">
  <img src="/icons/icon-192.png" alt="" width="56" height="56" />
  <h1 class="heading">Nudge</h1>
  <p class="ask">Enter your PIN</p>
  <PinPad label="PIN" {message} disabled={forgetting} onEnter={enter} />
  <button class="link quiet" onclick={forget} disabled={forgetting}>Forgot PIN?</button>
</main>

<style>
  .lock-screen {
    min-height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: calc(env(safe-area-inset-top) + env(titlebar-area-height, 0px) + var(--top-gap)) 22px
      calc(24px + env(safe-area-inset-bottom));
    background: var(--bg);
  }

  img {
    border-radius: 13px;
  }

  h1 {
    margin-top: 16px;
  }

  .ask {
    margin: 2px 0 18px;
    color: var(--muted);
  }

  .link {
    margin-top: 22px;
    padding: 8px;
    font-size: 14px;
  }
</style>
