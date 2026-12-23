// Regression coverage for lyrics download + serve through the Dexie cache.
//
// `lyricsQueries.songLyrics` wires the lyrics fetch through `cachedSwr` with a
// `fromCache` read (db.lyrics.get) and an `apply` write (db.lyrics.put of the
// full FullLyricsMetadata Payload). We mock `cachedSwr` to capture those three
// callbacks, then drive them directly against an in-memory Dexie lyrics-table
// shim to assert:
//   - apply() persists the local lyrics Payload keyed by SongId
//   - fromCache() serves a primed result from a previously-cached row
//     (offline / instant-paint path)
//   - remote() is what feeds apply() on a cache miss (download path)

import type { LibraryCacheDb } from '/@/renderer/cache/db';
import type { CachedLyrics } from '/@/renderer/cache/types';
import type { QueueSong } from '/@/shared/types/domain-types';

import { beforeEach, describe, expect, it, vi } from 'vitest';

// --- captured cachedSwr args ------------------------------------------

interface CachedSwrArgs<T> {
    apply?: (db: LibraryCacheDb, fresh: T) => Promise<void>;
    ctx: unknown;
    fromCache?: (db: LibraryCacheDb) => Promise<T | undefined>;
    queryKey: unknown;
    remote: (ctx: unknown) => Promise<T>;
}

const mocks = vi.hoisted(() => ({
    internetLyrics: { current: null as unknown },
    jfLyrics: { current: 'plain lyrics line' as unknown },
    lastSwr: { current: undefined as CachedSwrArgs<any> | undefined },
    lyricsSettings: { current: { fetch: false, preferLocalLyrics: false } },
    prevQueryData: { current: undefined as unknown },
    serverFeature: { current: 'lyricsSingleStructured' },
    structuredLyrics: { current: undefined as unknown },
}));

vi.mock('/@/renderer/cache', () => ({
    cachedSwr: <T>(args: CachedSwrArgs<T>): Promise<T> => {
        mocks.lastSwr.current = args;
        // Mimic the real runner's cache-first contract closely enough for the
        // test: if the consumer asked for a fromCache read we don't drive it
        // here (the tests invoke the callbacks explicitly), just resolve via
        // remote so the queryFn settles.
        return args.remote(args.ctx);
    },
    readSnapshot: () => undefined,
    snapshotSwr: async <T>(args: { ctx: unknown; remote: (ctx: unknown) => Promise<T> }) =>
        args.remote(args.ctx),
    // Faithful stand-in for the real cache helper (which has its own unit tests
    // in cache/sync/lyrics-row.test.ts). Importing the real one would pull the
    // api controller into this isolated wiring test.
    toLyricsRow: (songId: string, result: unknown, nowMs: number) => {
        const meta = (Array.isArray(result) ? result[0] : result) as
            null | undefined | { lyrics?: unknown };
        if (!meta || meta.lyrics == null) {
            return {
                __cachedAt: nowMs,
                Lyrics: '',
                Payload: undefined,
                SongId: songId,
                Synced: false,
            };
        }
        const synced = Array.isArray(meta.lyrics);
        return {
            __cachedAt: nowMs,
            Lyrics: synced ? JSON.stringify(meta.lyrics) : (meta.lyrics as string),
            Payload: meta,
            SongId: songId,
            Synced: synced,
        };
    },
}));

vi.mock('/@/renderer/store', () => ({
    getServerById: () => ({ name: 'Test Server', type: 'jellyfin' }),
    useSettingsStore: {
        getState: () => ({ lyrics: mocks.lyricsSettings.current }),
    },
}));

vi.mock('/@/renderer/lib/react-query', () => ({
    queryClient: {
        getQueryData: () => mocks.prevQueryData.current,
        setQueryData: (_key: unknown, update: (prev: unknown) => unknown) => {
            mocks.prevQueryData.current = update(mocks.prevQueryData.current);
        },
    },
}));

vi.mock('is-electron', () => {
    // The internet providers are reached over Electron IPC.
    Object.assign(window, {
        api: { lyrics: { getRemoteLyricsBySong: async () => mocks.internetLyrics.current } },
    });
    return { default: () => true };
});

vi.mock('/@/shared/api/utils', () => ({
    hasFeature: (_server: unknown, feature: string) => feature === mocks.serverFeature.current,
}));

vi.mock('/@/renderer/api', () => ({
    api: {
        controller: {
            getLyrics: vi.fn(async () => mocks.jfLyrics.current),
            getStructuredLyrics: vi.fn(async () => mocks.structuredLyrics.current),
        },
    },
}));

vi.mock('/@/renderer/api/query-keys', () => ({
    queryKeys: {
        songs: {
            lyrics: (serverId: string, query: { songId: string }) => [serverId, 'lyrics', query],
            lyricsByRemoteId: () => ['lyricsByRemoteId'],
            lyricsSearch: () => ['lyricsSearch'],
        },
    },
}));

// --- in-memory Dexie lyrics-table shim --------------------------------

class LyricsTableShim {
    readonly rows = new Map<string, CachedLyrics>();

    async get(songId: string): Promise<CachedLyrics | undefined> {
        return this.rows.get(songId);
    }

    async put(row: CachedLyrics): Promise<void> {
        this.rows.set(row.SongId, row);
    }
}

const makeDb = (): { db: LibraryCacheDb; lyrics: LyricsTableShim } => {
    const lyrics = new LyricsTableShim();
    return { db: { lyrics } as unknown as LibraryCacheDb, lyrics };
};

import { lyricsQueries } from '/@/renderer/features/lyrics/api/lyrics-api';

const song = (): QueueSong =>
    ({
        _serverId: 'srv1',
        artists: [{ id: 'a1', name: 'Artist' }],
        id: 'song-1',
        name: 'Song A',
    }) as unknown as QueueSong;

beforeEach(() => {
    mocks.lastSwr.current = undefined;
    mocks.prevQueryData.current = undefined;
    mocks.serverFeature.current = 'lyricsSingleStructured';
    mocks.structuredLyrics.current = undefined;
    mocks.jfLyrics.current = 'plain lyrics line';
    mocks.internetLyrics.current = null;
    mocks.lyricsSettings.current = { fetch: false, preferLocalLyrics: false };
});

const row = (lyrics: string, remote: boolean) =>
    ({
        Payload: { artist: 'Artist', lyrics, name: 'Song A', remote, source: 'x' },
        SongId: 'song-1',
    }) as CachedLyrics;

const captureSwr = async () => {
    const options = lyricsQueries.songLyrics(
        { options: {}, query: { songId: 'song-1' }, serverId: 'srv1' },
        song(),
    );
    await options.queryFn!({ signal: undefined } as never);
    return mocks.lastSwr.current!;
};

describe('lyrics cache and the local lyrics preference', () => {
    it.each([
        ['swaps in an internet match when internet lyrics win', false, 'internet', 'internet'],
        ['keeps the server lyric when no provider matches', false, null, 'server'],
        ['keeps the server lyric when local lyrics are preferred', true, 'internet', 'server'],
    ])('%s', async (_label, preferLocalLyrics, internet, expected) => {
        const swr = await captureSwr();
        const { db, lyrics } = makeDb();
        lyrics.rows.set('song-1', row('server', false));
        mocks.lyricsSettings.current = { fetch: true, preferLocalLyrics };
        mocks.internetLyrics.current = internet && { lyrics: internet, remote: true };

        const cached = await swr.fromCache!(db);
        expect(cached.selected.lyrics).toBe('server');

        mocks.prevQueryData.current = cached;
        await new Promise((resolve) => setTimeout(resolve));
        expect((mocks.prevQueryData.current as typeof cached).selected.lyrics).toBe(expected);
    });

    it('keeps a cached server lyric over an automatic match, not over a chosen one', async () => {
        const swr = await captureSwr();
        const { db, lyrics } = makeDb();
        lyrics.rows.set('song-1', row('server line', false));
        const selected = { lyrics: 'internet line', remote: true };

        await swr.apply!(db, { selected });
        expect(lyrics.rows.get('song-1')?.Payload?.lyrics).toBe('server line');

        await swr.apply!(db, { overrideSelection: { id: '1' }, selected });
        expect(lyrics.rows.get('song-1')?.Payload?.lyrics).toBe('internet line');
    });
});

describe('lyrics Dexie cache wiring', () => {
    it('downloads via remote() and persists the Payload via apply() (cache write)', async () => {
        const options = lyricsQueries.songLyrics(
            { options: {}, query: { songId: 'song-1' }, serverId: 'srv1' },
            song(),
        );

        // Drive the queryFn — our cachedSwr mock captures the callbacks and
        // returns the remote() result (the download path on a cache miss).
        const fresh = await options.queryFn!({ signal: undefined } as never);
        expect(mocks.lastSwr.current).toBeDefined();

        // The freshly downloaded result carries the server lyrics.
        expect((fresh as { local: unknown }).local).toBeTruthy();

        // Now exercise apply() — the cache write the SWR runner performs after
        // a successful download — and assert it persisted the Payload.
        const { db, lyrics } = makeDb();
        await mocks.lastSwr.current!.apply!(db, fresh);

        const row = lyrics.rows.get('song-1');
        expect(row).toBeDefined();
        expect(row?.SongId).toBe('song-1');
        expect(row?.Payload).toBeTruthy();
        expect(row?.Lyrics).toContain('plain lyrics line');
    });

    it('serves a primed result from cache via fromCache() (offline read)', async () => {
        const options = lyricsQueries.songLyrics(
            { options: {}, query: { songId: 'song-1' }, serverId: 'srv1' },
            song(),
        );
        // Invoke the queryFn so our cachedSwr mock captures the callbacks.
        await options.queryFn!({ signal: undefined } as never);

        const { db, lyrics } = makeDb();
        // Seed a previously-downloaded row.
        lyrics.rows.set('song-1', {
            __cachedAt: Date.now(),
            Lyrics: 'cached line',
            Payload: {
                artist: 'Artist',
                lyrics: 'cached line',
                name: 'Song A',
                remote: false,
                source: 'Test Server',
            },
            SongId: 'song-1',
            Synced: false,
        } as CachedLyrics);

        const seeded = await mocks.lastSwr.current!.fromCache!(db);
        expect(seeded).toBeDefined();
        expect((seeded as { local: { lyrics: string } }).local.lyrics).toBe('cached line');
        expect((seeded as { selected: { lyrics: string } }).selected.lyrics).toBe('cached line');
    });

    it('fromCache() returns undefined on a true miss (falls through to remote)', async () => {
        const options = lyricsQueries.songLyrics(
            { options: {}, query: { songId: 'song-1' }, serverId: 'srv1' },
            song(),
        );
        await options.queryFn!({ signal: undefined } as never);

        const { db } = makeDb();
        const seeded = await mocks.lastSwr.current!.fromCache!(db);
        expect(seeded).toBeUndefined();
    });

    it.each([
        ['a search override', { overrideSelection: { id: 'remote-1', source: 'lrclib' } }],
        ['a Clear', { suppressRemoteAuto: true }],
    ])('fromCache() is bypassed while %s is pending', async (_label, prev) => {
        const options = lyricsQueries.songLyrics(
            { options: {}, query: { songId: 'song-1' }, serverId: 'srv1' },
            song(),
        );
        await options.queryFn!({ signal: undefined } as never);

        const { db, lyrics } = makeDb();
        lyrics.rows.set('song-1', {
            __cachedAt: Date.now(),
            Lyrics: 'cached line',
            Payload: { lyrics: 'cached line', remote: true, source: 'lrclib' },
            SongId: 'song-1',
            Synced: false,
        } as CachedLyrics);

        mocks.prevQueryData.current = prev;
        expect(await mocks.lastSwr.current!.fromCache!(db)).toBeUndefined();
    });

    it.each([
        ['on a first load', undefined],
        ['after a cached single lyric', { selectedStructuredIndex: 0, suppressRemoteAuto: true }],
    ])('defaults to the first synced main structured lyric %s', async (_label, prev) => {
        mocks.prevQueryData.current = prev;
        mocks.serverFeature.current = 'lyricsMultipleStructured';
        mocks.structuredLyrics.current = [
            { lang: 'eng', lyrics: 'plain text', synced: false },
            { kind: 'main', lang: 'eng', lyrics: [{ startMs: 0, text: 'a' }], synced: true },
        ];
        const options = lyricsQueries.songLyrics(
            { options: {}, query: { songId: 'song-1' }, serverId: 'srv1' },
            song(),
        );

        const fresh = (await options.queryFn!({ signal: undefined } as never)) as {
            selectedStructuredIndex: number;
            selectedSynced: boolean;
        };
        expect(fresh.selectedStructuredIndex).toBe(1);
        expect(fresh.selectedSynced).toBe(true);
    });
});
