// Tests for fineScroll.js, run with gjs outside GNOME Shell.
// FakeSlider copies the logic of GNOME Shell 50.1's Slider (ui/slider.js);
// only GObject signals are replaced by plain arrays.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import system from 'system';
import {attach} from '../bin/fineScroll.js';

// the test writes a settings file: only ever inside a scratch folder
if (!GLib.get_user_data_dir().startsWith('/tmp/')) {
    print('refusing to run: XDG_DATA_HOME is not a scratch folder');
    system.exit(2);
}

Math.clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const UP = Clutter.ScrollDirection.UP, DOWN = Clutter.ScrollDirection.DOWN, SMOOTH = Clutter.ScrollDirection.SMOOTH;

class FakeSlider {
    constructor(value, rtl = false) {
        this._value = value;
        this._maxValue = 1;
        this._unsnappedValue = null;
        this.rtl = rtl;
        this.handlers = [];
    }
    get value() { return this._value; }
    set value(v) { this._value = v; }
    _snapToMark(value) { return value; }
    _applyDelta(delta) {
        const base = this._unsnappedValue ?? this._value;
        const oldValue = this._value;
        this._unsnappedValue = Math.clamp(base + delta, 0, this._maxValue);
        this.value = this._snapToMark(this._unsnappedValue);
        return this._value !== oldValue;
    }
    step(nSteps) { return this._applyDelta(nSteps * 0.02); }
    connect(signal, handler) { this.handlers.push(handler); }
    get_text_direction() { return this.rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR; }

    /* the extension rounds the slider like this: Math.round(value * 100) */
    get brightness() { return Math.round(this.value * 100); }

    wheel(direction, {flags = 0, delta = [0, 0], scrollFlags = 0} = {}) {
        const event = {get_flags: () => flags, get_scroll_direction: () => direction,
            get_scroll_delta: () => delta, get_scroll_flags: () => scrollFlags};
        for (const handler of this.handlers)
            if (handler(this, event))
                return 'fine-scroll';
        this.step(direction === UP ? 1 : direction === DOWN ? -1 : delta[0]);   // the shell's own default
        return 'shell default';
    }
}

let fakeNow = 1_000_000;
Date.now = () => fakeNow;
let failures = 0;
function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failures++;
    print(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got      ${JSON.stringify(actual)}\n      expected ${JSON.stringify(expected)}`}`);
}

/* one wheel click at a time */
function clicks(slider, direction, count, gapMs = 100) {
    const seen = [];
    for (let i = 0; i < count; i++) {
        seen.push(slider.wheel(direction));
        fakeNow += gapMs;
    }
    return seen;
}

// 1. every click is exactly one unit, and the extension always sees whole numbers
let s = new FakeSlider(1.0);
attach(s);
const trail = [];
for (let i = 0; i < 12; i++) { s.wheel(DOWN); fakeNow += 100; trail.push(s.brightness); }
check('12 clicks down: 99, 98, ... 88', trail, [99, 98, 97, 96, 95, 94, 93, 92, 91, 90, 89, 88]);
clicks(s, UP, 5);
check('5 clicks up from there', s.brightness, 93);

// 2. a burst of events for one physical click counts once
s = new FakeSlider(1.0); attach(s);
s.wheel(DOWN); fakeNow += 4; s.wheel(DOWN); fakeNow += 3; s.wheel(DOWN);
check('three events 3-4 ms apart: one click', s.brightness, 99);
fakeNow += 100; s.wheel(DOWN); fakeNow += 49; s.wheel(DOWN);
check('second event at 49 ms is still merged', s.brightness, 98);
fakeNow += 100; s.wheel(DOWN); fakeNow += 51; s.wheel(DOWN);
check('second event at 51 ms is a new click', s.brightness, 96);

// 3. starting from an off-grid position (after dragging), the first click lands on a whole number
s = new FakeSlider(0.967); attach(s);
s.wheel(UP); fakeNow += 100; check('from 96.7 up', s.value, 0.98);
s.wheel(DOWN); fakeNow += 100; check('then down', s.value, 0.97);
s.wheel(DOWN); fakeNow += 100; check('then down again', s.value, 0.96);

// 4. touchpad / high-resolution wheels (smooth events) add up in fractions
s = new FakeSlider(1.0); attach(s);
const how = s.wheel(SMOOTH, {delta: [-0.5, -0.5]}); fakeNow += 100;
check('smooth event is handled by fine-scroll', how, 'fine-scroll');
const first = s.value; s.wheel(SMOOTH, {delta: [-0.5, -0.5]});
check('two half-clicks make one unit', [first, s.value], [0.995, 0.99]);
s.wheel(SMOOTH, {delta: [-0.5, -0.5], scrollFlags: Clutter.ScrollFlags.INVERTED});
check('inverted flag flips the direction', s.value, 0.995);
let r = new FakeSlider(0.5, true); attach(r);
r.wheel(SMOOTH, {delta: [1, 1]});
check('right-to-left flips the direction', r.value, 0.49);

// 5. events it should leave to the shell
s = new FakeSlider(1.0); attach(s);
check('touch-emulated scroll is left alone',
    s.wheel(DOWN, {flags: Clutter.EventFlags.FLAG_POINTER_EMULATED}), 'shell default');
fakeNow += 100;
check('the shell default really is 2 per click', s.brightness, 98);
s = new FakeSlider(1.0); attach(s); s._applyDelta = undefined;   // as if a future shell lacked it
check('a slider without the shell method is left alone',
    s.handlers[0](s, {get_flags: () => 0, get_scroll_direction: () => DOWN}), Clutter.EVENT_PROPAGATE);

// 6. stays inside the slider's range
s = new FakeSlider(0.01); attach(s);
clicks(s, DOWN, 5); check('cannot go below 0', s.value, 0);
clicks(s, UP, 105); check('cannot go above 100', s.value, 1);

// 7. a problem here must never stop the extension from creating its sliders.
//    (The second case makes fineScroll.js report the problem through
//    console.error, which is the expected "fine scroll unavailable" line.)
let threw = false;
try { attach(undefined); attach(null); } catch (e) { threw = true; }
check('attaching to nothing is harmless', threw, false);
threw = false;
try { attach({connect() { throw new Error('already destroyed'); }}); } catch (e) { threw = true; }
check('a slider that refuses the connection does not break the caller', threw, false);

// 8. the settings file
const dir = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/ddc-brightness-fast`);
try { dir.make_directory_with_parents(null); } catch (e) { /* exists */ }
const file = dir.get_child('wheel.json');
const write = text => file.replace_contents(text, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
const fresh = () => { const x = new FakeSlider(1.0); attach(x); return x; };

write(JSON.stringify({step: 3, merge_ms: 20}));
s = fresh(); s.wheel(DOWN); fakeNow += 15; s.wheel(DOWN);
check('step 3, merge 20 ms: two events 15 ms apart', s.brightness, 97);
fakeNow += 100; s.wheel(DOWN); check('and a later event', s.brightness, 94);

write('{ this is not json');
s = fresh(); clicks(s, DOWN, 3); check('malformed file: back to 1 per click', s.brightness, 97);

write(JSON.stringify({step: 'x', merge_ms: -5}));
s = fresh(); s.wheel(DOWN); fakeNow += 5; s.wheel(DOWN);
check('nonsense values: back to the defaults', s.brightness, 99);

write(JSON.stringify({step: 0, merge_ms: 500}));
s = fresh(); s.wheel(DOWN); fakeNow += 5; s.wheel(DOWN); fakeNow += 600; s.wheel(DOWN);
check('step 0 is ignored (1 per click), merge 500 ms honoured', s.brightness, 98);

write(JSON.stringify({step: 500}));
s = fresh(); s.wheel(DOWN); check('step above 100 is capped at 100', s.brightness, 0);

try { file.delete(null); dir.delete(null); } catch (e) { /* leave it */ }

print(failures ? `\n${failures} FAILED` : '\nALL PASSED');
system.exit(failures ? 1 : 0);
