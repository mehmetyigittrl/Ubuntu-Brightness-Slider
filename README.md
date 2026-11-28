# Ubuntu-Brightness-Slider

Makes the brightness sliders of the GNOME Shell extension
[**Brightness control using ddcutil**](https://extensions.gnome.org/extension/2645/brightness-control-using-ddcutil/)
respond instantly on desktop monitors, and makes the mouse wheel move them one level at a time.

GNOME has no brightness control for external monitors: its slider exists only for backlit
laptop panels. The extension fills the gap by sending DDC/CI commands to the monitors, but it
starts a fresh `ddcutil` for every slider movement, and each start costs 0.1 to 0.7 seconds
while it re-identifies the monitor.

## What is in here

| Part | Files | What it does |
|---|---|---|
| Fast helper | `bin/daemon.py`, `bin/ddcutil-fast` | A small background process keeps the monitors' control buses open and writes the brightness itself. A slider step costs about 16 ms instead of 500 to 700 ms. |
| Wheel tweak | `bin/fineScroll.js`, `bin/reapply-tweak` | One wheel click moves exactly one level. GNOME's own slider moves two, and some mice report one click as several events. |
| Guard | `systemd/ddc-brightness-fast-tweak.*` | GNOME updates extensions by itself, which would wipe the tweak. The guard re-inserts it into every update GNOME downloads, before that update is installed. |

Everything runs as your own user. The only step that needs administrator rights is
installing `ddcutil`.

## Install

```sh
sudo apt install ddcutil
./install.sh
```

If the script says that files of the extension changed, log out and back in. GNOME reads an
extension's code only at login.

If the extension is not installed yet, either install it from its page (linked above) or run
`./install.sh --with-extension`.

## Update

```sh
git pull
./install.sh
```

Running it again is always safe: identical files are skipped, the helper is restarted only when
it changed, and your `wheel.json` is kept.

## Settings

`~/.local/share/ddc-brightness-fast/wheel.json`:

```json
{
  "step": 1,
  "merge_ms": 50
}
```

- `step`: how many levels one wheel click moves. Monitors have 0 to 100.
- `merge_ms`: wheel events closer together than this count as one click. Raise it if one click
  moves two levels. Lower it if quick scrolling feels swallowed.

Changes take effect at once, without logging out.

## Uninstall

```sh
./uninstall.sh
```

This removes the helper, the guard and the tweak. The extension and `ddcutil` stay installed.
Log out and back in afterwards.

## How it works

- **Fast helper.** The extension is told to use `ddcutil-fast` instead of `ddcutil`. Brightness
  writes go to the helper over a local socket; everything else goes to the real `ddcutil`. If
  the helper is not running, `ddcutil-fast` simply runs `ddcutil`: slower, never broken.
- **Safety.** The helper accepts only brightness (VCP 0x10) and backlight (0x6B) writes, keeps
  writes to one monitor at least 25 ms apart, and 250 ms after the last write reads the value
  back and repeats it if the monitor dropped it. Some monitors do drop writes: one of the two
  this was built on ignores about 1 in 60 fast ones.
- **Wheel tweak.** Four small insertions in the extension's `extension.js`, plus
  `fineScroll.js`. `reapply-tweak` makes them only if every line they attach to is found exactly
  once, checks the result for syntax errors and writes the file in one step. If it cannot apply
  them, it leaves the file alone and says so.
- **Guard.** GNOME Shell checks extensions.gnome.org once a day, downloads updates into
  `~/.local/share/gnome-shell/extension-updates/<uuid>/` and installs them at the next login.
  The guard watches that folder and re-inserts the tweak into the download. If an update changed
  the code too much, it is installed without the tweak: the wheel moves two levels per click
  again, the sliders keep working, and you get a desktop notification.

## Tests

```sh
tests/run.sh
```

70 checks, all run against scratch copies and fake monitors. Nothing touches the installed
helper, the real extension or a monitor.

## Tested on

Ubuntu 26.04, GNOME Shell 50.1 on Wayland, NVIDIA RTX 5060 with the 595 driver, Lenovo
ThinkVision E27Q-40 (DisplayPort) and T27q-20 (HDMI).

## Known limits

- GNOME loads an extension's code only at login, so a change to the wheel tweak needs one log
  out and back in. Changes to the helper do not.
- A write takes 21 ms on the DisplayPort monitor and 2 ms on the HDMI one, so during a drag the
  monitors update about every 32 ms and 24 ms.
- Leave GNOME's "Allow extension installation" setting on. The same switch controls whether
  extensions in your home folder are loaded at all; turning it off removes the sliders.

## Licence

MIT. Anyone may use, change and share this project for any purpose, including in commercial or
closed-source software, as long as the copyright and permission notice are kept. The full text
is in [LICENSE](LICENSE).

The GNOME extension and `ddcutil` are separate programs with their own licences (both
GPL-2.0-or-later). This repository contains none of their code.

## Credits

Extension: [daitj/gnome-display-brightness-ddcutil](https://github.com/daitj/gnome-display-brightness-ddcutil),
GPL-2.0-or-later.
[ddcutil](https://www.ddcutil.com) by Sanford Rockowitz.
