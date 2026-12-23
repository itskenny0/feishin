/**
 * Run `fn` once, `delayMs` from now and then in the next idle period, so heavy
 * cache work never competes with first paint. Returns a cancel function.
 * iOS WebKit has no requestIdleCallback; there the delay alone has to do.
 */
export const runWhenIdle = (fn: () => void, delayMs: number): (() => void) => {
    let idleId: number | undefined;
    const timer = setTimeout(() => {
        if (typeof requestIdleCallback === 'function') {
            idleId = requestIdleCallback(() => fn(), { timeout: 5_000 });
        } else {
            fn();
        }
    }, delayMs);
    return () => {
        clearTimeout(timer);
        if (idleId !== undefined) cancelIdleCallback(idleId);
    };
};
