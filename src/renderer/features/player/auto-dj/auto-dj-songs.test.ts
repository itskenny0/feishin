import type { QueryClient } from '@tanstack/react-query';

import { describe, expect, it, vi } from 'vitest';

import { runAutoDjSongs } from '/@/renderer/features/player/auto-dj/auto-dj-songs';
import { AUTO_DJ_STRATEGY } from '/@/renderer/store/settings.store';

vi.mock('/@/renderer/features/songs/api/songs-api', () => ({
    songsQueries: {
        random: (args: { query: { genre?: unknown } }) => ({
            pool: args.query.genre ? 'genre' : 'random',
        }),
    },
}));

vi.mock('/@/renderer/store/settings.store', () => ({
    AUTO_DJ_STRATEGY: { LIBRARY_RANDOM: 'library_random', SIMILAR: 'similar' },
}));

const queryClient = {
    fetchQuery: async ({ pool }: { pool: string }) => ({
        items: Array.from({ length: 50 }, (_, i) => ({ id: `${pool}-${i}` })),
    }),
} as unknown as QueryClient;

const collect = (itemCount: number) =>
    runAutoDjSongs({
        allowDuplicates: false,
        currentSong: { genres: [{ id: 'g', name: 'Rock' }], id: 'now' } as never,
        itemCount,
        musicFolderId: 'folder',
        onlySimilar: false,
        queryClient,
        queueSongIdSet: new Set(),
        server: null,
        serverId: 's',
        songStrategy: AUTO_DJ_STRATEGY.SIMILAR,
        trySimilarSongs: false,
    });

const fromGenre = async (itemCount: number) =>
    (await collect(itemCount)).filter((song) => song.id.startsWith('genre')).length;

describe('runAutoDjSongs without similar-songs support', () => {
    it('keeps random spice to a fifth of the request', async () => {
        expect(await fromGenre(5)).toBe(4);
        expect(await fromGenre(10)).toBe(8);
    });

    it('adds no spice to requests under five', async () => {
        expect(await fromGenre(3)).toBe(3);
    });
});
