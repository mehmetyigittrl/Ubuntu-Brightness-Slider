/* fine-scroll.js
 *
 * Added locally; not part of the upstream extension.
 *
 * GNOME Shell's slider moves 2% per mouse-wheel click, and some mice report
 * one physical click as a burst of two or three events, so a click can change
 * the brightness by a different amount every time. This makes a click move the
 * slider by a fixed small number of brightness units.
 *
 * It moves the slider only through its public "value", so it works the same on
 * GNOME Shell 46 and later. Touchpads and high-resolution wheels are left to
 * GNOME itself, whose handling of them differs from version to version.
 *
 * Both numbers can be changed while GNOME is running, in
 * ~/.local/share/ddc-brightness-fast/wheel.json   e.g.  {"step": 1, "merge_ms": 50}
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

const DEFAULTS = {step: 1, merge_ms: 50};
const CONFIG = `${GLib.get_user_data_dir()}/ddc-brightness-fast/wheel.json`;

function settings() {
    const config = {...DEFAULTS};
    try {
        const [, contents] = GLib.file_get_contents(CONFIG);
        Object.assign(config, JSON.parse(new TextDecoder().decode(contents)));
    } catch {
        // missing or malformed file: keep the defaults
    }
    const wholeNumber = (value, fallback) =>
        Number.isInteger(value) && value > 0 ? value : fallback;
    return {
        step: Math.min(wholeNumber(config.step, DEFAULTS.step), 100),
        merge_ms: Math.min(wholeNumber(config.merge_ms, DEFAULTS.merge_ms), 1000),
    };
}

function move(slider, units) {
    const max = slider.maximumValue ?? slider._maxValue ?? 1;
    // start from the whole number the extension acts on, so each step lands exactly on one
    const start = Math.round(slider.value * 100) * max / 100;
    const next = Math.min(Math.max(0, start + units * max / 100), max);
    // GNOME 50 and later keep an unrounded position besides the visible one. Keep it in
    // step, so that GNOME's own scrolling continues from where a click left the slider.
    if ('_unsnappedValue' in slider)
        slider._unsnappedValue = next;
    slider.value = next;
}

function wheelHandler(slider) {
    let lastClick = 0;

    return (actor, event) => {
        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_PROPAGATE;

        const direction = event.get_scroll_direction();
        // only single wheel clicks are handled here, see the note at the top
        if (direction !== Clutter.ScrollDirection.UP && direction !== Clutter.ScrollDirection.DOWN)
            return Clutter.EVENT_PROPAGATE;

        const {step, merge_ms} = settings();
        // events this close together are one physical click
        if (Date.now() - lastClick < merge_ms)
            return Clutter.EVENT_STOP;
        lastClick = Date.now();

        move(slider, direction === Clutter.ScrollDirection.UP ? step : -step);
        return Clutter.EVENT_STOP;
    };
}

export function attach(slider) {
    // never let a problem here stop the extension from creating its sliders
    try {
        slider?.connect('scroll-event', wheelHandler(slider));
    } catch (e) {
        console.error(`display-brightness-ddcutil extension: fine scroll unavailable (${e.message})`);
    }
}
