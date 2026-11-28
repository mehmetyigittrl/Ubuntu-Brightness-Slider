/* fine-scroll.js
 *
 * Added locally; not part of the upstream extension.
 *
 * GNOME Shell's slider moves 2% per mouse-wheel click, and some mice report
 * one physical click as a burst of two or three events, so a click can change
 * the brightness by a different amount every time. This makes a click move the
 * slider by a fixed small number of brightness units.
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
    const unit = slider._maxValue / 100;
    // whole steps start from the whole number the extension acts on, so each lands exactly on it
    if (Number.isInteger(units))
        slider._unsnappedValue = Math.round(slider.value / unit) * unit;
    slider._applyDelta(units * unit);
}

function wheelHandler(slider) {
    let lastClick = 0;

    return (actor, event) => {
        if (typeof slider._applyDelta !== 'function' ||
            event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_PROPAGATE;

        const {step, merge_ms} = settings();
        const direction = event.get_scroll_direction();
        let units;

        if (direction === Clutter.ScrollDirection.SMOOTH) {
            // touchpads and high-resolution wheels report fractions of a click
            units = step * event.get_scroll_delta()[0];
            if (event.get_scroll_flags() & Clutter.ScrollFlags.INVERTED)
                units = -units;
            if (slider.get_text_direction() === Clutter.TextDirection.RTL)
                units = -units;
        } else if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.DOWN) {
            // events this close together are one physical click
            if (Date.now() - lastClick < merge_ms)
                return Clutter.EVENT_STOP;
            lastClick = Date.now();
            units = direction === Clutter.ScrollDirection.UP ? step : -step;
        } else {
            return Clutter.EVENT_PROPAGATE;
        }

        move(slider, units);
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
