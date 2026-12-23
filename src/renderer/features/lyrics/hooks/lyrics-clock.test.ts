import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PlayerStatus } from '/@/shared/types/types';

const local = vi.hoisted(() => ({
    onProgress: undefined as ((p: { timestamp: number }) => void) | undefined,
    onStatus: undefined as ((p: { status: string }) => void) | undefined,
}));

vi.mock('/@/renderer/store', () => ({
    subscribePlayerStatus: (cb: typeof local.onStatus) => {
        local.onStatus = cb;
        return () => {};
    },
    usePlayerStoreBase: { getState: () => ({ player: { status: 'paused' } }) },
}));

vi.mock('/@/renderer/store/timestamp.store', () => ({
    subscribePlayerProgress: (cb: typeof local.onProgress) => {
        local.onProgress = cb;
        return () => {};
    },
    useTimestampStoreBase: { getState: () => ({ timestamp: 12 }) },
}));

import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import {
    getLyricsClockSec,
    getLyricsClockStatus,
    subscribeLyricsClockProgress,
    subscribeLyricsClockStatus,
} from '/@/renderer/features/lyrics/hooks/lyrics-clock';

const { actions } = useRemoteTargetStore.getState();
const mirror = (positionMs: number, isPaused: boolean) =>
    actions.setMirrored({
        playState: {
            ...useRemoteTargetStore.getState().mirrored.playState,
            isPaused,
            positionMs,
            positionSampledAt: Date.now(),
        },
    });

describe('lyrics clock', () => {
    beforeEach(() => actions.clearTarget());

    it('follows the local player without a Connect target', () => {
        const onProgress = vi.fn();
        const unsubscribe = subscribeLyricsClockProgress(onProgress);

        local.onProgress?.({ timestamp: 13 });

        expect(getLyricsClockSec()).toBe(12);
        expect(getLyricsClockStatus()).toBe(PlayerStatus.PAUSED);
        expect(onProgress).toHaveBeenCalledWith(13);
        unsubscribe();
    });

    it('follows the Connect target and ignores local ticks while one is set', () => {
        const onProgress = vi.fn();
        const onStatus = vi.fn();
        const unsubscribeProgress = subscribeLyricsClockProgress(onProgress);
        const unsubscribeStatus = subscribeLyricsClockStatus(onStatus);

        actions.setTarget({
            capabilities: [],
            deviceId: 'd1',
            deviceName: 'Speaker',
            sessionId: 's1',
        });
        mirror(42_000, true);
        onProgress.mockClear();
        onStatus.mockClear();

        local.onProgress?.({ timestamp: 13 });
        local.onStatus?.({ status: PlayerStatus.PLAYING });
        // A repeated poll of the paused target is not progress.
        mirror(42_000, true);

        expect(onProgress).not.toHaveBeenCalled();
        expect(onStatus).not.toHaveBeenCalled();
        expect(getLyricsClockSec()).toBe(42);

        mirror(50_000, false);

        expect(onStatus).toHaveBeenCalledWith(PlayerStatus.PLAYING);
        expect(onProgress).toHaveBeenCalledTimes(1);
        expect(onProgress.mock.calls[0][0]).toBeCloseTo(50, 0);
        unsubscribeProgress();
        unsubscribeStatus();
    });
});
