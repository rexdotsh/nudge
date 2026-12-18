<script lang="ts" module>
  export type PinChange = 'on' | 'off' | 'change';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { lock } from '../lib/lock.svelte';
  import { toasts } from '../lib/toasts.svelte';
  import PinPad from './PinPad.svelte';
  import Sheet from './Sheet.svelte';

  let { change, onClose }: { change: PinChange; onClose: () => void } = $props();

  type Step = 'current' | 'new' | 'again';

  const FLOWS: Record<PinChange, { label: string; first: Step; done: string }> = {
    on: { label: 'Turn on the PIN lock', first: 'new', done: 'Nudge now asks for your PIN on this device' },
    off: { label: 'Turn off the PIN lock', first: 'current', done: 'PIN lock is off' },
    change: { label: 'Change PIN', first: 'current', done: 'PIN changed' },
  };

  const TITLES: Record<Step, string> = {
    current: 'Enter your PIN',
    new: 'Choose a 4-digit PIN',
    again: 'Enter it again',
  };

  const flow = $derived(FLOWS[change]);
  let step = $state<Step>(untrack(() => FLOWS[change].first));
  let chosen = '';
  let message = $state('');

  function after(done: Step): Step | null {
    if (done === 'new') return 'again';
    return done === 'current' && change !== 'off' ? 'new' : null;
  }

  async function accepts(pin: string): Promise<boolean> {
    if (step === 'current') {
      const right = await lock.check(pin);
      message = right ? '' : 'Wrong PIN';
      return right;
    }
    if (step === 'new' || pin === chosen) {
      chosen = pin;
      message = '';
      return true;
    }
    message = "The PINs didn't match. Choose one again.";
    step = 'new';
    return false;
  }

  async function enter(pin: string): Promise<boolean> {
    if (!(await accepts(pin))) return false;
    const next = after(step);
    if (next) {
      step = next;
      return true;
    }
    await (change === 'off' ? lock.turnOff() : lock.setPin(pin));
    toasts.show(flow.done);
    onClose();
    return true;
  }
</script>

<Sheet label={flow.label} {onClose}>
  <h2 class="heading">{TITLES[step]}</h2>
  <p class="hint">
    {step === 'current' ? flow.label : 'It only locks Nudge on this device. Other devices keep their own.'}
  </p>
  <PinPad label={TITLES[step]} {message} onEnter={enter} />
</Sheet>

<style>
  h2 {
    margin-top: 2px;
    text-align: center;
  }

  .hint {
    margin: 2px 0 14px;
    color: var(--muted);
    font-size: 14px;
    text-align: center;
  }
</style>
