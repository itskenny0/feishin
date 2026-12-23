// Behavioural tests for runLyricsSweep against a lightweight Dexie shim and an
// injected lyrics fetcher (so no real network / IndexedDB is touched).
//
// Contracts:
//  - Every cached song is considered; a hit writes a positive row, a null
//    result writes a negative marker.
//  - A song that already has a lyrics row is skipped (fetcher NOT called).
//  - Resume starts from the persisted syncMeta checkpoint.
//  - On completion syncMeta('lyrics') is hydrationState 'full' with no checkpoint.

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LibraryCacheDb } from '../db';
import type { CachedLyrics } from '../types';

const net = vi.hoisted(() => ({ online: true, serverAnswers: true }));
vi.mock('/@/renderer/lib/network-status', () => ({
    getIsOnline: () => net.online,
    getNavigatorOnline: () => net.online,
    probeReachability: async () => {
        net.online = net.serverAnswers;
    },
    subscribeIsOnline: () => () => {},
}));

// The sweep imports the api controller for its default fetcher; the tests
// inject `fetchLyrics`, so stub the controller to keep its heavy
// react-query/window side-effects out of the test environment.
vi.mock('/@/renderer/api/controller', () => ({
    controller: { getLyrics: vi.fn(), getStructuredLyrics: vi.fn() },
}));

import type { SweepContext } from './sweep';

import { useCacheStore } from '../store';
import { runLyricsSweep } from './lyrics';

const server = { id: 'srv', name: 'Test', type: 'jellyfin' } as never;

const makeDb = (songIds: string[], existingLyrics: Record<string, CachedLyrics> = {}) => {
    const lyrics = new Map<string, CachedLyrics>(Object.entries(existingLyrics));
    const songs = new Map(
        songIds.map((id) => [id, { Id: id, Payload: { artists: [], id, name: id } }]),
    );
    const syncMeta = new Map<string, { nextStartIndex?: number }>();
    const db = {
        lyrics: {
            bulkGet: async (ids: string[]) => ids.map((id) => lyrics.get(id)),
            bulkPut: async (rows: CachedLyrics[]) => {
                for (const r of rows) lyrics.set(r.SongId, r);
            },
            count: async () => lyrics.size,
        },
        songs: {
            bulkGet: async (ids: string[]) => ids.map((id) => songs.get(id)),
            orderBy: () => ({ primaryKeys: async () => [...songIds].sort() }),
        },
        syncMeta: {
            get: async (k: string) => syncMeta.get(k),
            put: async (m: { EntityType: string; nextStartIndex?: number }) => {
                syncMeta.set(m.EntityType, m);
            },
        },
    } as unknown as LibraryCacheDb;
    return { db, lyrics, syncMeta };
};

const ctx = (db: LibraryCacheDb): SweepContext => ({
    db,
    entity: 'lyrics',
    signal: new AbortController().signal,
});

const positive = (text: string) => ({
    artist: 'A',
    lyrics: text,
    name: 'N',
    remote: false,
    source: 'srv',
});

afterEach(() => {
    vi.clearAllMocks();
    net.online = true;
    net.serverAnswers = true;
});

describe('runLyricsSweep', () => {
    it('writes positive rows for hits and negative markers for misses', async () => {
        const { db, lyrics } = makeDb(['a', 'b', 'c']);
        const fetchLyrics = vi.fn(async (song: { id: string }) =>
            song.id === 'c' ? null : positive(`lyrics-${song.id}`),
        );

        await runLyricsSweep(ctx(db), server, { fetchLyrics, now: () => 100 });

        expect(lyrics.get('a')).toMatchObject({ Lyrics: 'lyrics-a', SongId: 'a', Synced: false });
        expect(lyrics.get('b')).toMatchObject({ Lyrics: 'lyrics-b' });
        // miss → negative marker: empty Lyrics, no Payload
        expect(lyrics.get('c')).toMatchObject({ Lyrics: '', Payload: undefined, SongId: 'c' });
        expect(fetchLyrics).toHaveBeenCalledTimes(3);
    });

    it('skips songs that already have a lyrics row (no fetch)', async () => {
        const { db } = makeDb(['a', 'b'], {
            a: {
                __cachedAt: 1,
                Lyrics: 'cached',
                Payload: positive('cached'),
                SongId: 'a',
                Synced: false,
            },
        });
        const fetchLyrics = vi.fn(async (song: { id: string }) => positive(`x-${song.id}`));

        await runLyricsSweep(ctx(db), server, { fetchLyrics, now: () => 1 });

        const fetchedIds = fetchLyrics.mock.calls.map((c) => (c[0] as { id: string }).id);
        expect(fetchedIds).toEqual(['b']);
    });

    it('resumes from the persisted checkpoint', async () => {
        const { db, syncMeta } = makeDb(['a', 'b', 'c']);
        syncMeta.set('lyrics', { nextStartIndex: 2 } as never);
        const fetchLyrics = vi.fn(async (song: { id: string }) => positive(song.id));

        await runLyricsSweep(ctx(db), server, { fetchLyrics, now: () => 1 });

        const fetchedIds = fetchLyrics.mock.calls.map((c) => (c[0] as { id: string }).id);
        expect(fetchedIds).toEqual(['c']);
    });

    it('marks the entity full with no checkpoint on completion', async () => {
        const { db, syncMeta } = makeDb(['a']);
        await runLyricsSweep(ctx(db), server, {
            fetchLyrics: async () => positive('x'),
            now: () => 1,
        });

        expect(syncMeta.get('lyrics')).toMatchObject({
            hydrationState: 'full',
            nextStartIndex: undefined,
        });
    });

    it('does not record a fetch cut short by a cancel as "no lyrics"', async () => {
        const { db, lyrics } = makeDb(['a']);
        const controller = new AbortController();
        await runLyricsSweep({ db, entity: 'lyrics', signal: controller.signal }, server, {
            fetchLyrics: async () => {
                controller.abort();
                return null;
            },
            now: () => 1,
        });

        // No permanent negative marker - the next sweep must retry the song.
        expect(lyrics.has('a')).toBe(false);
    });

    it('does not record a failed request as "no lyrics"', async () => {
        const { db, lyrics } = makeDb(['a', 'b']);
        await runLyricsSweep(ctx(db), server, {
            fetchLyrics: async (song: { id: string }) => {
                if (song.id === 'a') throw new Error('Failed to get lyrics');
                return null;
            },
            now: () => 1,
        });

        expect(lyrics.has('a')).toBe(false);
        // The server's own "none" is an answer and stays recorded.
        expect(lyrics.has('b')).toBe(true);
    });

    // Jellyfin's 404 for "no lyrics" has no CORS headers. The browser reports it
    // as a dead connection, which sets the offline latch. The first-sync gate
    // waits for this sweep, so stopping here would lock the user out for good.
    it('completes when failed requests only look like a lost connection', async () => {
        const { db, lyrics, syncMeta } = makeDb(['a', 'b']);
        await runLyricsSweep(ctx(db), server, {
            fetchLyrics: async (song: { id: string }) => {
                if (song.id === 'a') return positive('x');
                net.online = false;
                throw new Error('A network error occurred');
            },
            now: () => 1,
        });

        expect(lyrics.has('a')).toBe(true);
        expect(lyrics.has('b')).toBe(false);
        expect(syncMeta.get('lyrics')).toMatchObject({ hydrationState: 'full' });
        expect(useCacheStore.getState().hydrationStates.lyrics).toBe('full');
    });

    it('stops without moving the checkpoint when the server is really gone', async () => {
        const { db, lyrics, syncMeta } = makeDb(['a', 'b']);
        net.serverAnswers = false;
        await runLyricsSweep(ctx(db), server, {
            fetchLyrics: async () => {
                net.online = false;
                throw new Error('A network error occurred');
            },
            now: () => 1,
        });

        expect(lyrics.size).toBe(0);
        expect(syncMeta.has('lyrics')).toBe(false);
        expect(useCacheStore.getState().hydrationStates.lyrics).toBe('partial');
    });

    it('publishes no progress after a cancel in the middle of a chunk', async () => {
        const ids = Array.from({ length: 450 }, (_, i) => `s${String(i).padStart(3, '0')}`);
        const { db, syncMeta } = makeDb(ids);
        const controller = new AbortController();
        let calls = 0;
        await runLyricsSweep({ db, entity: 'lyrics', signal: controller.signal }, server, {
            fetchLyrics: async () => {
                calls += 1;
                if (calls === 10) {
                    // What cancelHydration does.
                    controller.abort();
                    useCacheStore.getState().actions.setSweep(undefined);
                }
                return positive('x');
            },
            now: () => 1,
        });

        expect(useCacheStore.getState().sweep).toBeUndefined();
        // The skipped rest of the chunk is still ahead of the checkpoint.
        expect(syncMeta.get('lyrics')?.nextStartIndex ?? 0).toBe(0);
    });
});
