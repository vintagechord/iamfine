const REPEATED_TAP_MS = 500;
const REPEATED_TAP_RADIUS = 24;

type Tap = { x: number; y: number; until: number; control: Element | null };

let lastTap: Tap = { x: 0, y: 0, until: 0, control: null };
let tapBeforeChange = lastTap;

/** The time counts from when the screen is free again: a busy one handles the second tap late. */
function remember(tap: Omit<Tap, 'until'>): Tap {
    const remembered = { ...tap, until: Infinity };
    setTimeout(() => { remembered.until = Date.now() + REPEATED_TAP_MS; }, 0);
    return remembered;
}

/** The browser sends one click for a label and another for its box; both are the same control. */
function controlOf(target: EventTarget | null) {
    const element = target as Element | null;
    return element?.closest('label')?.control ?? element?.closest('a, button, input, select, summary, textarea') ?? null;
}

if (typeof window !== 'undefined') {
    window.addEventListener('click', (event) => {
        const { clientX: x, clientY: y, detail } = event;
        const control = controlOf(event.target);
        // When a row is deleted or a list closes, the next button slides under the finger.
        const hitsReplacement = (tap: Tap) => Date.now() < tap.until && control !== tap.control
            && Math.hypot(x - tap.x, y - tap.y) <= REPEATED_TAP_RADIUS;
        if (detail > 0 && (hitsReplacement(lastTap) || hitsReplacement(tapBeforeChange))) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        lastTap = remember({ x, y, control });
    }, true);
}

/** Call when the screen is replaced later than the tap itself, such as after saving or on a new page. */
export function ignoreRepeatedTap() {
    tapBeforeChange = remember(lastTap);
}
