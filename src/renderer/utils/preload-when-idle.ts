import { runWhenIdle } from '/@/renderer/cache/run-when-idle';

const SETTLE_DELAY_MS = 3000;

const whenIdle = () => new Promise<void>((resolve) => void runWhenIdle(resolve, 0));

/**
 * Load chunks the first screen does not need, one at a time, once the app has
 * settled, so their first use does not wait for a download. Returns a cancel
 * function for effect cleanup.
 */
export const preloadWhenIdle = (loaders: (() => Promise<unknown>)[]): (() => void) => {
    let cancelled = false;

    const timer = setTimeout(async () => {
        for (const load of loaders) {
            await whenIdle();
            if (cancelled) return;
            // The component's own lazy() import reports a real failure
            await load().catch(() => undefined);
        }
    }, SETTLE_DELAY_MS);

    return () => {
        cancelled = true;
        clearTimeout(timer);
    };
};
