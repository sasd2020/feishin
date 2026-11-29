// Frame pacing for the ambient WebGL layers (diffuse, particles, pond, fluted glass).
// - Caps rendering so 120Hz displays don't double the GPU work of slow-moving effects.
// - While the user scrolls, swipes, clicks or types, ambient layers drop to a lower rate so the
//   GPU and main thread stay free for the interaction, then return to full rate shortly after.

const BUSY_HOLD_MS = 250;
let busyUntil = 0;

const markBusy = () => {
    busyUntil = performance.now() + BUSY_HOLD_MS;
};

if (typeof window !== 'undefined') {
    const opts = { capture: true, passive: true };
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown', 'scroll']) {
        window.addEventListener(type, markBusy, opts);
    }
}

const isUserInteracting = (now = performance.now()) => now < busyUntil;

interface FramePacer {
    (now: number): boolean;
}

// Returns a pacer that answers "should this frame render?". Several loops sharing one pacer get the
// same answer for the same rAF timestamp, so they stay frame-locked.
export const createFramePacer = (fps: number, busyFps = Math.min(fps, 30)): FramePacer => {
    let lastRendered = 0;
    let lastNow = -1;
    let lastDecision = true;
    return (now: number) => {
        if (now === lastNow) return lastDecision;
        lastNow = now;
        const target = isUserInteracting(now) ? busyFps : fps;
        // Small tolerance so a 60fps cap on a 60Hz display never skips frames due to jitter
        lastDecision = !lastRendered || now - lastRendered >= 1000 / target - 3;
        if (lastDecision) lastRendered = now;
        return lastDecision;
    };
};
