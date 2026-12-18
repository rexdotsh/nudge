<script lang="ts">
  import { tick } from '../lib/haptics';
  import { lock } from '../lib/lock.svelte';
  import { shake } from '../lib/motion.svelte';
  import { PIN_LENGTH } from '../lib/pin';
  import { composing } from '../lib/shortcuts';
  import { ui } from '../lib/ui.svelte';
  import Icon from './Icon.svelte';

  let {
    label,
    message,
    disabled = false,
    onEnter,
  }: { label: string; message: string; disabled?: boolean; onEnter: (pin: string) => Promise<boolean> } = $props();

  const id = $props.id();
  const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  let pin = $state('');
  let busy = $state(false);
  let dots: HTMLElement | undefined = $state();
  const blocked = $derived(disabled || busy || lock.waiting);

  async function enter(typed: string) {
    if (blocked) return;
    pin = typed.replace(/\D/g, '').slice(0, PIN_LENGTH);
    if (pin.length < PIN_LENGTH) return;
    busy = true;
    const accepted = await onEnter(pin).finally(() => (busy = false));
    pin = '';
    if (accepted) return;
    tick();
    if (dots) shake(dots);
  }

  function erase() {
    if (!blocked) pin = pin.slice(0, -1);
  }

  // The keypad stands in for the PIN field on touch screens, which may still have a keyboard attached.
  function press(event: KeyboardEvent) {
    if (ui.fine || event.ctrlKey || event.metaKey || event.altKey || composing(event)) return;
    if (/^\d$/.test(event.key)) void enter(pin + event.key);
    else if (event.key === 'Backspace') erase();
    else return;
    event.preventDefault();
  }
</script>

<svelte:window onkeydown={press} />

<div class="pin">
  <label class="dots" bind:this={dots}>
    {#each { length: PIN_LENGTH }, index (index)}
      <span class:filled={index < pin.length}></span>
    {/each}
    {#if ui.fine}
      <input
        {@attach (node) => node.focus()}
        data-autofocus
        class="sr-only"
        type="password"
        inputmode="numeric"
        autocomplete="off"
        maxlength={PIN_LENGTH}
        aria-label={label}
        aria-describedby="{id}-message"
        readonly={blocked}
        value={pin}
        oninput={(event) => {
          void enter(event.currentTarget.value);
          event.currentTarget.value = pin;
        }}
      />
    {/if}
  </label>
  <p id="{id}-message" class="message" role="alert">
    {lock.waiting ? 'Too many tries. Wait a moment, then try again.' : message}
  </p>
  {#if !ui.fine}
    <p class="sr-only" role="status">{pin.length} of {PIN_LENGTH} digits entered</p>
    <div class="keys" role="group" aria-label={label}>
      {#each DIGITS as digit (digit)}
        <button class="key press" disabled={blocked} onclick={() => enter(pin + digit)}>{digit}</button>
      {/each}
      <button class="key press zero" disabled={blocked} onclick={() => enter(`${pin}0`)}>0</button>
      <button class="key press erase" aria-label="Delete" disabled={blocked || pin === ''} onclick={erase}
        ><Icon name="backspace" size={24} /></button
      >
    </div>
  {/if}
</div>

<style>
  .pin {
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .dots {
    display: flex;
    gap: 18px;
    padding: 10px;
    cursor: text;
  }

  .dots span {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1.5px var(--faint);
    transition: background var(--fast);
  }

  .dots:has(input:focus-visible) span {
    box-shadow: inset 0 0 0 1.5px var(--ink-2);
  }

  .dots span.filled {
    background: var(--on);
    box-shadow: none;
  }

  .message {
    min-height: 1.45em;
    margin: 6px 0 0;
    color: var(--accent);
    font-size: 14px;
    text-align: center;
  }

  .keys {
    margin-top: 18px;
    display: grid;
    grid-template-columns: repeat(3, 72px);
    gap: 14px 26px;
  }

  .key {
    height: 72px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow:
      inset 0 0 0 1px var(--edge),
      var(--lift);
    font-size: 27px;
    font-variant-numeric: tabular-nums;
  }

  .key:active {
    background: var(--raised);
  }

  .zero {
    grid-column: 2;
  }

  .erase {
    display: grid;
    place-items: center;
    background: none;
    box-shadow: none;
    color: var(--muted);
  }

  .erase:disabled {
    opacity: 0;
  }
</style>
