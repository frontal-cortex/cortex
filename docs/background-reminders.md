# Linux background reminders

In the desktop app, open **Home → More → Tools & settings → Briefing settings**, enable **Private reminders on this device**, then check **Also remind me after Cortex closes**. This choice applies to the current vault and Linux account. Each vault needs its own opt-in. The browser and other platforms keep their usual while-open behavior.

This requires a systemd user session, `/usr/bin/systemctl`, `/usr/bin/notify-send`, a stable Cortex executable or AppImage path and a working desktop notification service. No root privileges are needed. Delivery depends on your desktop session and notification settings. The timer does not wake a powered-off or sleeping machine.

## What runs

One user timer per opted-in vault runs a short-lived Cortex process every five minutes. It also checks after a missed timer interval. While active, the timer handles reminders even when the window is open. The app transfers sent deadline IDs when switching delivery modes.

Each check reads the desktop owner's saved briefing preferences before scanning and again before sending. Disabling or pausing the briefing suspends delivery. Changes must reach the host to take effect. The worker uses the same local Markdown scan and exclusion rules as Today. It respects the morning time, quiet hours, muted kinds and folders, dismissals and snoozes. A large vault may need extra time and disk activity. It never opens a window, starts a server, updates the vault, or calls an AI provider.

Deadlines from the past seven days through the selected lead day share one notification with a count. The count can include one requested decision review per day. Linked reviews require the Organizer to be enabled and the linked sources to remain accessible and unmuted. An early notice is separate from the due-day reminder. A snoozed item can notify once more when it returns. Older sent IDs count as early notices. Successful delivery to the notification service records the IDs locally. A rejected request can retry on the next check. A crash between delivery and recording could cause a duplicate. Titles, folders and note text stay out of the notification and systemd units.

Cortex checks the timer when you open the vault, when the window regains focus and every five minutes. If the timer stops or a successful check is more than 12 minutes overdue, Home offers to switch back to while-open reminders. A check can succeed during quiet hours without sending anything.

## Stop or inspect

Uncheck **Also remind me after Cortex closes** to return to while-open delivery. Turn off **Private reminders on this device** to stop both modes. Either action removes background consent first and then disables and removes the timer and service. Do this before moving the vault or uninstalling Cortex. If you move the executable, turn background reminders off and back on to refresh its path.

Run `systemctl --user list-timers --all 'cortex-reminders-*'` to inspect timers. Each timer name ends in the same opaque ID as its local consent file. Under `$XDG_CONFIG_HOME` (normally `~/.config`), `com.cortex.app/reminders-<id>.json` holds the vault path, lead time, quiet hours and sent IDs with dates. An empty lock file can remain after removal.

If the app cannot remove a timer, replace `<id>` below with the matching ID. Remove the consent file, then clean up only that vault's units.

```sh
id='<id>'
config="${XDG_CONFIG_HOME:-$HOME/.config}"
rm -f "$config/com.cortex.app/reminders-$id.json"
systemctl --user disable --now "cortex-reminders-$id.timer"
rm -f "$config/systemd/user/cortex-reminders-$id.timer" "$config/systemd/user/cortex-reminders-$id.service"
systemctl --user daemon-reload
```
