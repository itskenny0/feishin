import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { preloadWhenIdle } from './preload-when-idle';

describe('preloadWhenIdle', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('window', {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('loads everything once the app has settled, also after a failed chunk', async () => {
        const first = vi.fn().mockRejectedValue(new Error('offline'));
        const second = vi.fn().mockResolvedValue(undefined);
        preloadWhenIdle([first, second]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(first).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5000);
        expect(first).toHaveBeenCalledOnce();
        expect(second).toHaveBeenCalledOnce();
    });

    it('loads nothing after it was cancelled', async () => {
        const load = vi.fn().mockResolvedValue(undefined);
        preloadWhenIdle([load])();
        await vi.advanceTimersByTimeAsync(10000);
        expect(load).not.toHaveBeenCalled();
    });
});
