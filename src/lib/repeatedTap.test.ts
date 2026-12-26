import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

const page = new EventTarget();
Object.assign(globalThis, { window: page });
const { ignoreRepeatedTap } = await import(new URL('./repeatedTap.ts', import.meta.url).href) as typeof import('./repeatedTap');

type Target = { closest: (selector: string) => unknown };
const button = (label: { control: Target } | null = null): Target => {
    const element: Target = { closest: (selector) => selector === 'label' ? label : element };
    return element;
};
const sameButton = button();
mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });

let pressed = 0;
page.addEventListener('click', () => { pressed += 1; });
/** True when the tap reached the button under it. Keyboard presses have no click count. A busy screen runs no timer afterwards. */
function tap(clientX: number, clientY: number, target = sameButton, { detail = 1, isBusy = false } = {}) {
    const before = pressed;
    const event = Object.defineProperty(new Event('click', { cancelable: true }), 'target', { value: target });
    page.dispatchEvent(Object.assign(event, { clientX, clientY, detail }));
    assert.equal(event.defaultPrevented, pressed === before);
    if (!isBusy) mock.timers.tick(0);
    return pressed > before;
}

test('after the screen changes under the finger, a second tap in the same spot is dropped', () => {
    const underneath = button();
    assert.ok(tap(100, 200));
    mock.timers.tick(3_000);
    ignoreRepeatedTap();
    assert.ok(!tap(104, 205, underneath), 'saving took a while and then closed the dialog');
    assert.ok(tap(100, 260, button()), 'another place works at once');
    mock.timers.tick(600);
    assert.ok(tap(100, 200, underneath), 'the same spot works again after a moment');
});

test('a second tap does not press another button that moved into the same spot', () => {
    const nextRow = button();
    assert.ok(tap(300, 400));
    mock.timers.tick(250);
    assert.ok(!tap(302, 401, nextRow));
    mock.timers.tick(100);
    assert.ok(!tap(302, 401, nextRow), 'a third quick tap is also dropped');
    mock.timers.tick(200);
    assert.ok(tap(302, 401, nextRow), 'it works again after a moment');
});

test('a second tap that a busy screen handles late is dropped too', () => {
    const nextRow = button();
    assert.ok(tap(100, 600, sameButton, { isBusy: true }));
    mock.timers.setTime(Date.now() + 700);
    assert.ok(!tap(102, 601, nextRow, { isBusy: true }), 'the finger was quick, but the screen stood still');
    mock.timers.tick(100);
    assert.ok(!tap(102, 601, nextRow), 'the next row has only just appeared');
    mock.timers.tick(600);
    assert.ok(tap(102, 601, nextRow), 'it works again after a moment');
    ignoreRepeatedTap();
    mock.timers.setTime(Date.now() + 700);
    assert.ok(!tap(102, 601, button()), 'the page that opened took a while to appear');
});

test('quick taps work as usual while nothing on the screen was replaced', () => {
    assert.ok(tap(40, 40));
    assert.ok(tap(40, 40));
});

test('a label and the box it checks are one control, and keyboard presses are never dropped', () => {
    const label: { control: Target } = { control: sameButton };
    const box = button(label);
    label.control = box;
    assert.ok(tap(500, 500, button(label)), 'the label');
    assert.ok(tap(500, 500, box), 'the click the browser passes on to the box');
    assert.ok(tap(500, 500, button(label)), 'unchecking right away');
    assert.ok(tap(0, 0, button(), { detail: 0 }));
    assert.ok(tap(0, 0, button(), { detail: 0 }));
});

test('a button that is back under the finger, such as after the back button closes a dialog, works at once', () => {
    const opener = button();
    assert.ok(tap(200, 200, opener));
    ignoreRepeatedTap();
    assert.ok(!tap(200, 200, button()), 'the dialog that just opened');
    mock.timers.tick(200);
    ignoreRepeatedTap();
    assert.ok(tap(200, 200, opener), 'the dialog closed again without a tap');
});
