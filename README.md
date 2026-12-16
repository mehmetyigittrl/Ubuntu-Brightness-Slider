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
| Installer | `install.sh`, `uninstall.sh`, `bin/extension-list` | Puts everything in place, switches the extension on and tries every monitor for real. |

Everything runs as your own user. The only step that needs administrator rights is
installing `ddcutil`.

## Install

```sh
sudo apt install ddcutil
./install.sh
```

The installer switches the extension on as well. If the extension was only just installed,
GNOME does not know it yet; it then comes up switched on after you log out and back in. GNOME
reads an extension's code only at login.

If the extension is not installed yet, either install it from its page (linked above) or run
`./install.sh --with-extension`.

At the end the installer tries every monitor for real, so the brightness changes briefly. For
each monitor it says whether brightness changes work.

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

This removes the helper, the guard and the tweak. The extension and `ddcutil` stay installed, and
the extension stays switched on, using plain `ddcutil` again. Log out and back in afterwards.

## How it works

- **Fast helper.** The extension is told to use `ddcutil-fast` instead of `ddcutil`. Brightness
  writes go to the helper over a local socket; everything else goes to the real `ddcutil`. If
  the helper is not running, `ddcutil-fast` simply runs `ddcutil`: slower, never broken.
- **Safety.** The helper accepts only brightness (VCP 0x10) and backlight (0x6B) writes, keeps
  writes to one monitor at least 25 ms apart, and 250 ms after the last write reads the value
  back and repeats it if the monitor dropped it. Some monitors do drop writes: one of the two
  this was built on ignores about 1 in 60 fast ones. If a monitor still reports another value
  after three attempts, it is ignoring the writes altogether, and you get a desktop notification.
- **Wheel tweak.** Four small insertions in the extension's `extension.js`, plus
  `fineScroll.js`. It moves the slider only through its public value, which is the same in GNOME
  Shell 46 and later. `reapply-tweak` makes the insertions only if every line they attach to is
  found exactly once, checks the result for syntax errors and writes the file in one step. If it
  cannot apply them, it leaves the file alone and says so.
- **Guard.** GNOME Shell checks extensions.gnome.org once a day, downloads updates into
  `~/.local/share/gnome-shell/extension-updates/<uuid>/` and installs them at the next login.
  The guard watches that folder and re-inserts the tweak into the download. If an update changed
  the code too much, it is installed without the tweak: the wheel moves two levels per click
  again, the sliders keep working, and you get a desktop notification.

## Tests

```sh
tests/run.sh
```

121 checks, all run against scratch copies and fake monitors. Nothing touches the installed
helper, the real extension or a monitor. The wheel logic is run against copies of the slider
code of GNOME Shell 46 and of GNOME Shell 50.

## Tested on

Ubuntu 26.04, GNOME Shell 50.1 on Wayland, NVIDIA RTX 5060 with the 595 driver, Lenovo
ThinkVision E27Q-40 (DisplayPort) and T27q-20 (HDMI).

The wheel logic needs GNOME Shell 46 or later. For 46 it is tested against a copy of that
version's slider code. It has not yet been run on a live GNOME older than 50.

## Troubleshooting

### No sliders appear

Ask GNOME what it thinks of the extension:

```sh
gnome-extensions info display-brightness-ddcutil@themightydeity.github.com
```

If it says `Enabled: No`, switch it on:

```sh
gnome-extensions enable display-brightness-ddcutil@themightydeity.github.com
```

If GNOME says it does not know the extension, the extension was installed since your last
login. Log out and back in; it is switched on from then on.

### The slider moves but the brightness does not change

The monitor takes the command but does not act on it. Software cannot force it to: on such a
monitor even plain `ddcutil setvcp 10 <value>` has no effect. The helper notices it shortly after
you stop moving the slider and shows a desktop notification.

What to try, in this order:

1. Open the monitor's own menu and try to change the brightness there. If that is greyed out
   or missing, a picture mode is locking it. Switch off Dynamic Contrast (DCR), Low Blue Light or
   Eye Care and auto brightness, or choose a plain preset such as sRGB or User.
2. Check that DDC/CI is switched on in the monitor's menu.
3. Connect the monitor through another input, HDMI instead of DisplayPort for example. Some
   monitors ignore commands on one input but not on another.

This is a known problem with a number of monitors. Reports and fixes are collected in
[ddcutil issue #323](https://github.com/rockowitz/ddcutil/issues/323).

### No monitor answers to ddcutil

```sh
ddcutil detect
```

should list each monitor. If it lists none, switch DDC/CI on in the monitor's menu and check the
cable: some adapters and docking stations do not pass the control channel at all.

### The wheel moves two levels per click

- Have you logged out and back in since the installer said the extension's files changed? GNOME
  loads an extension's code only at login.
- Run `./install.sh`. It says whether the wheel tweak could be added. An update of the extension
  that changed its code too much is installed without the tweak, and the guard then shows a
  desktop notification.

## Known limits

- GNOME loads an extension's code only at login, so a change to the wheel tweak needs one log
  out and back in. Changes to the helper do not.
- A write takes 21 ms on the DisplayPort monitor and 2 ms on the HDMI one, so during a drag the
  monitors update about every 32 ms and 24 ms.
- Leave GNOME's "Allow extension installation" setting on. The same switch controls whether
  extensions in your home folder are loaded at all; turning it off removes the sliders.
- Every run of the installer changes the brightness of each monitor for a few seconds, to test it.

## Licence

MIT. Anyone may use, change and share this project for any purpose, including in commercial or
closed-source software, as long as the copyright and permission notice are kept. The full text
is in [LICENSE](LICENSE).

The GNOME extension and `ddcutil` are separate programs with their own licences (both
GPL-2.0-or-later). This repository contains none of their code.

## Test

Test change.

## Credits

Extension: [daitj/gnome-display-brightness-ddcutil](https://github.com/daitj/gnome-display-brightness-ddcutil),
GPL-2.0-or-later.
[ddcutil](https://www.ddcutil.com) by Sanford Rockowitz.
