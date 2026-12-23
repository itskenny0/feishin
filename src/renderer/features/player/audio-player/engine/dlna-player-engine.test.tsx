import { act, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlayerStatus } from '/@/shared/types/types';

const mocks = vi.hoisted(() => {
    const dlnaPlayer = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
        get: (target, name: string) => (target[name] ??= vi.fn()),
    });
    const listeners = new Proxy({}, { get: () => () => () => {} });
    (window as any).api = { dlnaPlayer, dlnaPlayerListener: listeners };
    return {
        dlnaPlayer,
        events: {} as { onPlayerSeekToTimestamp: (p: { timestamp: number }) => void },
        status: 'playing' as string,
        transcode: { enabled: true, format: 'mp3' },
    };
});

vi.mock('is-electron', () => ({ default: () => true }));
vi.mock('/@/renderer/api', () => ({ api: { controller: { getImageUrl: () => undefined } } }));
vi.mock('/@/renderer/features/player/audio-player/hooks/use-player-events', () => ({
    usePlayerEvents: (callbacks: typeof mocks.events) => {
        mocks.events = callbacks;
    },
}));
// Like the Jellyfin controller: only a transcode can start at an offset.
vi.mock('/@/renderer/features/player/audio-player/hooks/use-stream-url', () => ({
    getSongUrl: async (
        song: { id: string },
        transcode: { enabled: boolean },
        _skipAutoTranscode?: boolean,
        _forRenderer?: boolean,
        startTime?: number,
    ) =>
        transcode.enabled
            ? `https://srv/Audio/${song.id}/stream.mp3?static=false` +
              (startTime ? `&startTimeTicks=${startTime * 10_000_000}` : '')
            : `https://srv/Items/${song.id}/Download`,
}));
vi.mock('/@/renderer/store', () => {
    const song = { _serverId: 'srv', _uniqueId: 'u1', id: 's1', name: 'Song' };
    const state = () => ({
        getPlayerData: () => ({ currentSong: song }),
        getQueue: () => ({ items: [song] }),
        player: { speed: 1, status: mocks.status },
    });
    return {
        usePlaybackSettings: () => ({ transcode: mocks.transcode }),
        usePlayerActions: () => ({}),
        usePlayerStore: { getState: state, subscribe: () => () => {} },
        useSettingsStore: { getState: () => ({ playback: {} }), subscribe: () => () => {} },
    };
});

import { DlnaPlayerEngine } from '/@/renderer/features/player/audio-player/engine/dlna-player-engine';

const engine = (playerStatus: PlayerStatus, isMuted = false) => {
    mocks.status = playerStatus;
    return (
        <DlnaPlayerEngine
            isMuted={isMuted}
            onEnded={() => {}}
            playerRef={createRef()}
            playerStatus={playerStatus}
            volume={50}
        />
    );
};

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('DlnaPlayerEngine', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('resumes and mutes in place after a seek on a transcoded stream', async () => {
        const { playUrl } = mocks.dlnaPlayer;
        const view = render(engine(PlayerStatus.PLAYING));
        await advance(3000);
        expect(playUrl).toHaveBeenCalledTimes(1);

        mocks.events.onPlayerSeekToTimestamp({ timestamp: 120 });
        await advance(3000);
        expect(playUrl).toHaveBeenCalledTimes(2);
        expect(playUrl.mock.lastCall![0]).toContain('startTimeTicks=1200000000');

        view.rerender(engine(PlayerStatus.PAUSED));
        await advance(3000);
        mocks.dlnaPlayer.play.mockClear();
        view.rerender(engine(PlayerStatus.PLAYING));
        await advance(3000);
        view.rerender(engine(PlayerStatus.PLAYING, true));
        await advance(3000);

        expect(mocks.dlnaPlayer.play).toHaveBeenCalled();
        expect(playUrl).toHaveBeenCalledTimes(2);
    });
});
