# Today AI Block

Add a panel of your own to Tau's Today page (called "今天" on mobile). What the panel shows is decided by your prompt. It generates once a day, the first time you open Tau that day, and shows the same result for the rest of the day.

## What it does

- **Generate from your prompt**: ask the AI to pick what matters most today, write a reminder, or summarize what you have been reading.
- **Optionally include your data**: send open todos, today's calendar, and cards from the past week. Each source has its own switch.
- **Once a day**: generating happens once per day, so opening the panel repeatedly does not spend quota. Use "Regenerate" when you want a fresh result.
- **Settings trigger updates**: changing the prompt or data sources regenerates the panel.

## Getting started

1. Install and enable the plugin, then go back to the Today page. The panel appears on the home screen, and you can drag it to another position.
2. Open "Today block settings" on the plugin page and write your prompt.
3. Turn on the data sources you want under "Data to send". The first read asks for your permission.
4. Return to the Today page to see the result.

## Permissions

Tau asks the first time a permission is needed, and you can change each one later under Permissions on the plugin page.

- **AI chat** (`ai:chat`): sends your prompt and the data you chose to the chat model configured in Tau. The plugin never sees your API key or endpoint; Tau makes the request and records usage under the plugin.
- **Read todos** (`todos:read`): reads open todos (title, due time, priority, tags) when the "Open todos" switch is on.
- **Read calendar** (`calendar:read`): reads today's events when the "Today's calendar" switch is on.
- **Read cards** (`cards:read`): reads titles and tags of cards updated in the past week when that switch is on.

Each read permission is used only while its switch is on. The plugin only reads this content; it never creates, edits, or deletes todos, events, or cards.

All sources are off by default. Enabling one and saving it authorizes sending those fields to Tau's configured AI provider — if that provider is a cloud service, the content leaves your device. Not sure? Use "Preview AI input" first to see exactly what would be sent.

## FAQ

**The panel stays empty.**
Check that the prompt is not empty and that Tau has a chat model configured. The plugin reuses Tau's chat model assignment, so there is no API key to fill in.

**Some data seems to be missing from the result.**
Use "Preview AI input" to check which sources lacked permission, failed to load, or hit a limit. Use "Allow access" in settings if needed. The panel does not show a separate incomplete-data banner.

**I want a different result today.**
Use "Regenerate" in the panel. That makes a new model call.

**A new day started but the panel did not update.**
The panel checks the date when you open the Today page or switch back to Tau from another app, and generates again after the date changes.

**How long are results kept?**
One per day. The last 20 results are kept under "Recent results" in the settings, sync with your library, and survive disabling the plugin.
