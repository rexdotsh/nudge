# Nudge

Personal reminders that show up on time. An installable PWA for iPhone, Android, Mac and Windows, running on one Cloudflare Worker and one SQLite Durable Object per person.

<p>
  <img src="docs/screenshots/ios-home.webp" width="260" alt="Home on iPhone: the next reminder on top with Done and Snooze, then the rest of today and a quieter Later list" />
  <img src="docs/screenshots/ios-composer.webp" width="260" alt="Typing a reminder: the time and the repeat it understood turn coral, and the send button says when it will remind and how often" />
  <img src="docs/screenshots/ios-editor.webp" width="260" alt="Editing a reminder" />
</p>
<p>
  <img src="docs/screenshots/windows-home.webp" width="800" alt="Nudge on Windows: the list with the editor docked beside it" />
</p>

- Type it like you'd say it: "book club last fri of the month 7pm".
- Real calendar repeats, plus "every 3 days after done", and a pause for when you're away.
- Web Push on time, with retries and Telegram alerts if something's off.
- Swiped a notification away and forgot? Turn on a "still to do" reminder that follows once, or every so often until it's done (for up to a day).
- Birthdays, if you want them, on their own: a heads-up at 9 PM the evening before and a nudge at 11:55 PM to wish them at midnight, never a to-do.
- One time zone on every device: it follows you when you travel, or stays where you fix it.
- Local first, works offline.

## Deploy

```sh
bun install
NUDGE_WORKER=<worker-name> bun run deploy
bun run secrets <worker-name>
```

Deploys use the [`cf` CLI](https://developers.cloudflare.com/cf/), which needs Node.js. With more than one Cloudflare account, pick one with `cf --profile` or `CLOUDFLARE_ACCOUNT_ID`.

For Telegram alerts, export `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` before `secrets`. Then open the Worker's URL, install it, and enter the setup code it printed. Add more devices from Settings. On Windows 11, Settings also offers an installable app.

## API

Agents and scripts get their own token from Settings → Agents → Connect an agent, and send it as a bearer token:

```sh
curl "$NUDGE_URL/api/v1/today" -H "Authorization: Bearer $NUDGE_TOKEN"
```

Endpoints, the data model and examples are in [`skills/nudge/SKILL.md`](skills/nudge/SKILL.md). Install the skill for an agent with `npx skills add rexdotsh/nudge`. A token shows up under Devices in Settings, where removing it revokes it.
