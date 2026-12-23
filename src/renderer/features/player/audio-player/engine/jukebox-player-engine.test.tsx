import { act, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlayerData } from '/@/shared/types/domain-types';
import { PlayerStatus } from '/@/shared/types/types';

type Query = { action: string; id?: string | string[]; index?: number };
const mocks = vi.hoisted(() => ({ control: vi.fn() }));

vi.mock('/@/renderer/features/player/audio-player/hooks/use-jukebox-control', () => ({
    useJukeboxControl: () => ({
        mutateAsync: ({ query }: { query: unknown }) => mocks.control(query),
    }),
}));

import { JukeboxPlayerEngine } from '/@/renderer/features/player/audio-player/engine/jukebox-player-engine';

// A jukebox server whose answers take `latencyMs`; `advance` is its own auto-advance.
const server = { currentIndex: 0, entries: [] as string[], latencyMs: 0, playing: false };

const handle = ({ action, id, index }: Query) => {
    if (action === 'set') server.entries = [id ?? []].flat();
    if (action === 'add') server.entries.push(...[id ?? []].flat());
    if (action === 'skip') server.currentIndex = index ?? 0;
    if (action === 'start') server.playing = true;
    if (action === 'stop') server.playing = false;
    if (action === 'remove') {
        server.entries.splice(index!, 1);
        if (index! < server.currentIndex) server.currentIndex -= 1;
    }
    if (action !== 'get') return null;
    return {
        jukeboxPlaylist: {
            currentIndex: server.currentIndex,
            entry: server.entries.map((entry) => ({ id: entry })),
            playing: server.playing,
            position: 5,
        },
    };
};

const onEnded = vi.fn();
const engine = (currentTrackId: string, nextTrackId: string, playerStatus: PlayerStatus) => (
    <JukeboxPlayerEngine
        currentTrackId={currentTrackId}
        enabled
        isMuted={false}
        nextTrackId={nextTrackId}
        onEnded={onEnded}
        onTick={() => {}}
        playerRef={createRef()}
        playerStatus={playerStatus}
        serverId="srv"
        volume={50}
    />
);

// In small steps, because React only applies state updates when act() returns.
const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 10) {
        await act(() => vi.advanceTimersByTimeAsync(10));
    }
};

describe('JukeboxPlayerEngine', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        Object.assign(server, { currentIndex: 0, entries: [], latencyMs: 50, playing: false });
        mocks.control.mockReset().mockImplementation(async (query: Query) => {
            // Handled on arrival, answered after the round trip.
            const response = handle(query);
            await new Promise((resolve) => setTimeout(resolve, server.latencyMs));
            return response;
        });
        onEnded.mockReset();
    });
    afterEach(() => void vi.useRealTimers());

    it('applies a skip and a pause made while the previous change is being set up', async () => {
        const view = render(engine('a', 'b', PlayerStatus.PLAYING));
        await advance(900);

        view.rerender(engine('b', 'c', PlayerStatus.PLAYING));
        await advance(20);
        view.rerender(engine('c', 'd', PlayerStatus.PLAYING));
        await advance(20);
        view.rerender(engine('c', 'd', PlayerStatus.PAUSED));
        await advance(3000);

        expect(server.entries).toEqual(['c', 'd']);
        expect(server.playing).toBe(false);
    });

    it('advances the local queue once when answers take longer than the poll interval', async () => {
        const view = render(engine('a', 'b', PlayerStatus.PLAYING));
        await advance(900);
        onEnded.mockImplementation(() => {
            view.rerender(engine('b', 'c', PlayerStatus.PLAYING));
            return { currentSong: { id: 'b' }, nextSong: { id: 'c' } } as PlayerData;
        });

        server.latencyMs = 1500;
        server.currentIndex = 1;
        await advance(12_000);

        expect(onEnded).toHaveBeenCalledTimes(1);
        expect(server.entries).toEqual(['b', 'c']);
    });
});
