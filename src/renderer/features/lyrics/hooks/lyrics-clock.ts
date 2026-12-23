// The position and status the synced lyric views follow: the mirrored remote
// player while a Connect target is selected, else the local one.

import { interpolatePositionMs } from '/@/renderer/features/jellyfin-remote-target/controller/remote-play';
import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import { subscribePlayerStatus, usePlayerStoreBase } from '/@/renderer/store';
import { subscribePlayerProgress, useTimestampStoreBase } from '/@/renderer/store/timestamp.store';
import { PlayerStatus } from '/@/shared/types/types';

export const isLyricsClockRemote = (): boolean =>
    useRemoteTargetStore.getState().targetDeviceId !== null;

export const getLyricsClockSec = (): number => {
    if (!isLyricsClockRemote()) return useTimestampStoreBase.getState().timestamp;

    const { nowPlayingItem, playState } = useRemoteTargetStore.getState().mirrored;
    return interpolatePositionMs(playState, Date.now(), nowPlayingItem?.duration) / 1000;
};

export const getLyricsClockStatus = (): PlayerStatus => {
    if (!isLyricsClockRemote()) return usePlayerStoreBase.getState().player.status;

    const { isPaused } = useRemoteTargetStore.getState().mirrored.playState;
    return isPaused ? PlayerStatus.PAUSED : PlayerStatus.PLAYING;
};

/** Fires on play / pause and when the followed player changes. */
export const subscribeLyricsClockStatus = (onChange: (status: PlayerStatus) => void) => {
    const unsubscribeLocal = subscribePlayerStatus(({ status }) => {
        if (!isLyricsClockRemote()) onChange(status);
    });
    const unsubscribeRemote = useRemoteTargetStore.subscribe((state, prev) => {
        const isSameTarget = state.targetDeviceId === prev.targetDeviceId;
        const isSameStatus =
            state.targetDeviceId === null ||
            state.mirrored.playState.isPaused === prev.mirrored.playState.isPaused;

        if (!isSameTarget || !isSameStatus) onChange(getLyricsClockStatus());
    });

    return () => {
        unsubscribeLocal();
        unsubscribeRemote();
    };
};

export const subscribeLyricsClockProgress = (onProgress: (timeSec: number) => void) => {
    const unsubscribeLocal = subscribePlayerProgress(({ timestamp }) => {
        if (!isLyricsClockRemote()) onProgress(timestamp);
    });
    const unsubscribeRemote = useRemoteTargetStore.subscribe((state, prev) => {
        if (state.targetDeviceId === null) return;

        const next = state.mirrored.playState;
        const last = prev.mirrored.playState;
        // Every poll re-samples a paused target at the same position.
        const isUnchanged =
            next.positionMs === last.positionMs &&
            (next.isPaused || next.positionSampledAt === last.positionSampledAt);

        if (!isUnchanged) onProgress(getLyricsClockSec());
    });

    return () => {
        unsubscribeLocal();
        unsubscribeRemote();
    };
};
