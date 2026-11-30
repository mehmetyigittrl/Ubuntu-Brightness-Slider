// Tests for fineScroll.js, run with gjs outside GNOME Shell.
//
// Two stand-ins copy the slider logic of two GNOME generations word for word
// from ui/slider.js and ui/barLevel.js: 46.0, the oldest one this supports, and
// 50.1. Only GObject signals are replaced by plain arrays. Every click test
// runs against both, so that a change which works on one GNOME but not on the
// other cannot go unnoticed again.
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
// exists in the Clutter of GNOME 49 and later only
const INVERTED = Clutter.ScrollFlags?.INVERTED ?? 0;

const UP = Clutter.ScrollDirection.UP, DOWN = Clutter.ScrollDirection.DOWN, SMOOTH = Clutter.ScrollDirection.SMOOTH;

/* barLevel.js: identical from GNOME 46 to 50 */
class FakeBarLevel {
    constructor(value) {
        this._maxValue = 1;
        this._value = value;
        this.handlers = [];
    }
    get value() { return this._value; }
    set value(value) {
        value = Math.max(Math.min(value, this._maxValue), 0);
        if (this._value === value)
            return;
        this._value = value;
    }
    get maximumValue() { return this._maxValue; }
    get_text_direction() { return Clutter.TextDirection.LTR; }
    connect(signal, handler) { this.handlers.push(handler); }

    /* the extension rounds the slider like this: Math.round(value * 100) */
    get brightness() { return Math.round(this.value * 100); }

    /* one event: first the handlers that were connected, then GNOME's own */
    wheel(direction, options = {}) {
        const event = {
            get_flags: () => options.flags ?? 0,
            get_scroll_direction: () => direction,
            get_scroll_delta: () => options.delta ?? [0, 0],
            get_scroll_flags: () => 0,
        };
        for (const handler of this.handlers)
            if (handler(this, event))
                return 'fine-scroll';
        this.vfunc_scroll_event(event);
        return 'GNOME';
    }
}

/* slider.js of 46.0, which also stands for 47 and 48 */
class FakeSlider46 extends FakeBarLevel {
    vfunc_scroll_event(event) {
        return this.scroll(event);
    }

    scroll(event) {
        let direction = event.get_scroll_direction();
        let delta = 0;

        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_PROPAGATE;

        if (direction === DOWN) {
            delta = -0.02;
        } else if (direction === UP) {
            delta = 0.02;
        } else if (direction === SMOOTH) {
            let [, dy] = event.get_scroll_delta();
            delta = -dy * 0.02;
        }

        this.value = Math.min(Math.max(0, this._value + delta), this._maxValue);

        return Clutter.EVENT_STOP;
    }
}

/* slider.js of 50.1 */
class FakeSlider50 extends FakeBarLevel {
    constructor(value) {
        super(value);
        this._unsnappedValue = null;
    }
    _snapToMark(value) { return value; }
    _applyDelta(delta) {
        const base = this._unsnappedValue ?? this._value;
        const oldValue = this._value;
        this._unsnappedValue = Math.clamp(base + delta, 0, this._maxValue);
        this.value = this._snapToMark(this._unsnappedValue);
        return this._value !== oldValue;
    }
    step(nSteps) { return this._applyDelta(nSteps * 0.02); }
    vfunc_scroll_event(event) {
        const direction = event.get_scroll_direction();
        let nSteps = 0;

        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_PROPAGATE;

        if (direction === DOWN) {
            nSteps = -1;
        } else if (direction === UP) {
            nSteps = 1;
        } else if (direction === SMOOTH) {
            const [dx] = event.get_scroll_delta();
            nSteps = dx;
            if (event.get_scroll_flags() & INVERTED)
                nSteps *= -1;
            if (this.get_text_direction() === Clutter.TextDirection.RTL)
                nSteps *= -1;
        }

        this.step(nSteps);

        return Clutter.EVENT_STOP;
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
    for (let i = 0; i < count; i++) {
        slider.wheel(direction);
        fakeNow += gapMs;
    }
}

let dir, file;
const GENERATIONS = [['GNOME 46', FakeSlider46], ['GNOME 50', FakeSlider50]];

for (const [name, Slider] of GENERATIONS) {
    const it = what => `${name}: ${what}`;

    // 1. every click is exactly one unit, and the extension always sees whole numbers
    let s = new Slider(1.0);
    attach(s);
    const trail = [];
    for (let i = 0; i < 12; i++) { s.wheel(DOWN); fakeNow += 100; trail.push(s.brightness); }
    check(it('12 clicks down give 99, 98, ... 88'), trail, [99, 98, 97, 96, 95, 94, 93, 92, 91, 90, 89, 88]);
    clicks(s, UP, 5);
    check(it('5 clicks up from there give 93'), s.brightness, 93);

    // 2. a burst of events for one physical click counts once
    s = new Slider(1.0); attach(s);
    s.wheel(DOWN); fakeNow += 4; s.wheel(DOWN); fakeNow += 3; s.wheel(DOWN);
    check(it('three events 3-4 ms apart are one click'), s.brightness, 99);
    fakeNow += 100; s.wheel(DOWN); fakeNow += 49; s.wheel(DOWN);
    check(it('a second event 49 ms later is still merged'), s.brightness, 98);
    fakeNow += 100; s.wheel(DOWN); fakeNow += 51; s.wheel(DOWN);
    check(it('a second event 51 ms later is a new click'), s.brightness, 96);

    // 3. starting from an off-grid position (after dragging), the first click lands on a whole number
    s = new Slider(0.967); attach(s);
    s.wheel(UP); fakeNow += 100; check(it('from 96.7 one click up gives 98'), s.value, 0.98);
    s.wheel(DOWN); fakeNow += 100; check(it('then down gives 97'), s.value, 0.97);
    s.wheel(DOWN); fakeNow += 100; check(it('then down again gives 96'), s.value, 0.96);

    // 4. what is left to GNOME itself
    s = new Slider(1.0); attach(s);
    check(it('a touch-emulated scroll is left to GNOME'),
        s.wheel(DOWN, {flags: Clutter.EventFlags.FLAG_POINTER_EMULATED}), 'GNOME');
    fakeNow += 100;
    check(it('and did not move the slider'), s.brightness, 100);
    s = new Slider(1.0);    // without the wheel logic, for comparison
    check(it('GNOME on its own moves 2 per click'), [s.wheel(DOWN), s.brightness], ['GNOME', 98]);
    s = new Slider(1.0); attach(s);
    check(it('touchpad scrolling is left to GNOME'), s.wheel(SMOOTH, {delta: [0.5, 0.5]}), 'GNOME');

    // 5. stays inside the slider's range
    s = new Slider(0.01); attach(s);
    clicks(s, DOWN, 5); check(it('cannot go below 0'), s.value, 0);
    clicks(s, UP, 105); check(it('cannot go above the maximum'), s.value, 1);

    // 6. the settings file
    dir = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/ddc-brightness-fast`);
    try { dir.make_directory_with_parents(null); } catch (e) { /* exists */ }
    file = dir.get_child('wheel.json');
    const write = text => file.replace_contents(
        new TextEncoder().encode(text), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    const fresh = () => { const x = new Slider(1.0); attach(x); return x; };

    write(JSON.stringify({step: 3, merge_ms: 20}));
    s = fresh(); s.wheel(DOWN); fakeNow += 15; s.wheel(DOWN);
    check(it('step 3, merge 20 ms: two events 15 ms apart'), s.brightness, 97);
    fakeNow += 100; s.wheel(DOWN); check(it('and a later event'), s.brightness, 94);

    write('{ this is not json');
    s = fresh(); clicks(s, DOWN, 3); check(it('malformed file: back to 1 per click'), s.brightness, 97);

    write(JSON.stringify({step: 'x', merge_ms: -5}));
    s = fresh(); s.wheel(DOWN); fakeNow += 5; s.wheel(DOWN);
    check(it('nonsense values: back to the defaults'), s.brightness, 99);

    write(JSON.stringify({step: 0, merge_ms: 500}));
    s = fresh(); s.wheel(DOWN); fakeNow += 5; s.wheel(DOWN); fakeNow += 600; s.wheel(DOWN);
    check(it('step 0 is ignored (1 per click), merge 500 ms honoured'), s.brightness, 98);

    write(JSON.stringify({step: 500}));
    s = fresh(); s.wheel(DOWN); check(it('step above 100 is capped at 100'), s.brightness, 0);

    // must not be left behind: the next generation's tests start from the defaults
    file.delete(null);
}

// GNOME's own scrolling must continue from where a click left the slider.
// GNOME 46 reads touchpad movement from the vertical axis, GNOME 50 from the horizontal one.
{
    let s = new FakeSlider46(1.0); attach(s);
    s.wheel(SMOOTH, {delta: [0, 1]}); s.wheel(DOWN); fakeNow += 100; s.wheel(SMOOTH, {delta: [0, 1]});
    check('GNOME 46: touchpad, click, touchpad gives 95 (98, 97, 95)', s.brightness, 95);

    s = new FakeSlider50(1.0); attach(s);
    s.wheel(SMOOTH, {delta: [-1, 0]}); s.wheel(DOWN); fakeNow += 100; s.wheel(SMOOTH, {delta: [-1, 0]});
    check('GNOME 50: touchpad, click, touchpad gives 95 (98, 97, 95)', s.brightness, 95);
}

// 7. a problem here must never stop the extension from creating its sliders.
//    (The second case makes fineScroll.js report the problem through
//    console.error, which is the expected "fine scroll unavailable" line.)
let threw = false;
try { attach(undefined); attach(null); } catch (e) { threw = true; }
check('attaching to nothing is harmless', threw, false);
threw = false;
try { attach({connect() { throw new Error('already destroyed'); }}); } catch (e) { threw = true; }
check('a slider that refuses the connection does not break the caller', threw, false);

try { dir.delete(null); } catch (e) { /* leave it */ }

print(failures ? `\n${failures} FAILED` : '\nALL PASSED');
system.exit(failures ? 1 : 0);
