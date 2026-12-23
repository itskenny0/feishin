// The per-entity sweeps against a mocked controller and a real Dexie DB.

import 'fake-indexeddb/auto';
import type { ServerListItem } from '/@/shared/types/domain-types';

import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntityType } from '../types';

type ListArgs = {
    query: { id?: string; limit?: number; musicFolderId?: string[]; startIndex?: number };
};

const jf = vi.hoisted(() => ({
    AlbumArtist: [] as { createdAt?: string; id: string; name: string }[],
    Artist: [] as { createdAt?: string; id: string; name: string }[],
    folders: [] as unknown[],
    playlistSongs: [] as { id: string }[],
}));

vi.mock('/@/renderer/api/controller', () => {
    const list = (rows: () => { id: string }[]) =>
        vi.fn(async ({ query }: ListArgs) => {
            jf.folders.push(query.musicFolderId);
            const { limit = Infinity, startIndex = 0 } = query;
            return {
                items: rows().slice(startIndex, startIndex + limit),
                totalRecordCount: rows().length,
            };
        });
    return {
        controller: {
            getAlbumArtistList: list(() => jf.AlbumArtist),
            getAlbumList: list(() => []),
            getArtistList: list(() => jf.Artist),
            getGenreList: list(() => []),
            getPlaylistSongList: list(() => jf.playlistSongs),
            getSongList: list(() => []),
        },
    };
});

// A finished sweep rebuilds the search index when idle, which could be after the
// test has closed its database. A search builds the index itself.
vi.stubGlobal('requestIdleCallback', () => 0);

// The search index and the in-memory rows read the active database.
const active = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db')>()),
    getActiveCacheDb: () => active.db,
}));
vi.mock('../capability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../capability')>()),
    isCacheAvailableSync: () => true,
}));

import { LibraryCacheDb } from '../db';
import { loadAlbumArtistsRows, resetRowCache } from '../local-cache';
import { resetSearchIndexes, searchArtistsLocal } from '../search';
import { runAlbumsSweep } from './albums';
import { runArtistsSweep } from './artists';
import { runFavoritesSweep } from './favorites';
import { runGenresSweep } from './genres';
import { runPlaylistSongsSweep } from './playlists';
import { runSongsSweep } from './songs';
import { setSweepRetryBaseMsForTests } from './sweep';

import { controller } from '/@/renderer/api/controller';

const DB_NAME = 'feishin-cache:entity-sweeps:user';
const SERVER = { id: 'srv', type: 'jellyfin', url: 'http://jf' } as ServerListItem;
const artist = (id: string, createdAt = '2020-01-01T00:00:00Z') => ({ createdAt, id, name: id });
const ctx = (entity: EntityType) => ({ db, entity, signal: new AbortController().signal });
const kind = async (k: string) =>
    (await db.artists.where('Kind').equals(k).primaryKeys()).sort().join();

let db: LibraryCacheDb;

beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setSweepRetryBaseMsForTests(0);
    db = new LibraryCacheDb(DB_NAME);
    await db.open();
    jf.AlbumArtist = [artist('both'), artist('album-only')];
    jf.Artist = [artist('both'), artist('song-only')];
    jf.folders = [];
    jf.playlistSongs = [];
});

afterEach(async () => {
    active.db = undefined;
    resetRowCache();
    resetSearchIndexes();
    db.close();
    await Dexie.delete(DB_NAME);
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

describe('runArtistsSweep', () => {
    it('lists an artist under every kind the server returns it for', async () => {
        await runArtistsSweep(ctx('artists'), SERVER);

        expect(await kind('AlbumArtist')).toBe('album-only,both');
        expect(await kind('Artist')).toBe('both,song-only');
    });

    it('drops an artist that neither list has any more', async () => {
        await runArtistsSweep(ctx('artists'), SERVER);
        jf.Artist = [artist('both')];
        await db.syncMeta.clear();
        await db.artists.toCollection().modify({ __cachedAt: 1 });

        await runArtistsSweep(ctx('artists'), SERVER);

        expect(await db.artists.toCollection().primaryKeys()).toEqual(['album-only', 'both']);
    });

    it('picks up new artists of both kinds in a delta', async () => {
        await runArtistsSweep(ctx('artists'), SERVER);
        const now = new Date().toISOString();
        // Newest first, as the server sorts a delta query.
        jf.AlbumArtist.unshift(artist('new-album-artist', now));
        jf.Artist.unshift(artist('new-song-artist', now));

        await runArtistsSweep(ctx('artists'), SERVER);

        expect(await kind('AlbumArtist')).toContain('new-album-artist');
        expect(await kind('Artist')).toContain('new-song-artist');
        expect((await db.syncMeta.get('artists'))?.hydrationState).toBe('full');
    });

    it('shows a new artist that is only an album artist after a delta', async () => {
        active.db = db;
        await runArtistsSweep(ctx('artists'), SERVER);
        const shown = async () => (await loadAlbumArtistsRows(db)).map((row) => row.Id);
        expect(await shown()).toHaveLength(2);
        expect(await searchArtistsLocal('new-album-artist')).toEqual([]);
        jf.AlbumArtist.unshift(artist('new-album-artist', new Date().toISOString()));

        await runArtistsSweep(ctx('artists'), SERVER);

        expect(await shown()).toContain('new-album-artist');
        expect((await searchArtistsLocal('new-album-artist')).map((a) => a.id)).toEqual([
            'new-album-artist',
        ]);
    });

    it('does not advance the delta cutoff when the second kind fails', async () => {
        await runArtistsSweep(ctx('artists'), SERVER);
        const synced = (await db.syncMeta.get('artists'))?.lastFullSyncAt;
        vi.mocked(controller.getArtistList).mockRejectedValue(new Error('502'));

        expect(await runArtistsSweep(ctx('artists'), SERVER)).toBe(false);

        expect((await db.syncMeta.get('artists'))?.lastFullSyncAt).toBe(synced);
    });

    it('stays unsynced when one kind cannot be counted', async () => {
        vi.mocked(controller.getArtistList).mockRejectedValue(new Error('502'));

        expect(await runArtistsSweep(ctx('artists'), SERVER)).toBe(false);

        expect(await db.syncMeta.get('artists')).toBeUndefined();
    });
});

it('sweeps ask for every music folder, whatever the user has selected', async () => {
    await runArtistsSweep(ctx('artists'), SERVER);
    await runAlbumsSweep(ctx('albums'), SERVER);
    await runSongsSweep(ctx('songs'), SERVER);
    await runGenresSweep(ctx('genres'), SERVER);
    await runFavoritesSweep(ctx('favorites'), SERVER);

    // The API layer fills in the selected folder when the field is falsy.
    expect(jf.folders.length).toBeGreaterThanOrEqual(8);
    for (const folder of jf.folders) expect(folder).toEqual([]);
});

describe('runPlaylistSongsSweep', () => {
    const cachedSongs = async () => (await db.playlistSongs.toArray()).map((r) => r.SongId);

    beforeEach(async () => {
        await db.playlists.put({ Id: 'p1' } as never);
        await db.playlistSongs.put({ ListOrder: 0, PlaylistId: 'p1', SongId: 'old' } as never);
        jf.playlistSongs = Array.from({ length: 1300 }, (_, i) => ({ id: `s${i}` }));
    });

    it('stores the whole list', async () => {
        await runPlaylistSongsSweep(ctx('playlists'), SERVER);

        const songs = await cachedSongs();
        expect(songs).toHaveLength(1300);
        expect(songs).not.toContain('old');
        // A limit would make the controller return one page, unchecked.
        const [args] = vi.mocked(controller.getPlaylistSongList).mock.calls[0];
        expect(args.query.limit).toBeUndefined();
    });

    it('keeps the cached songs when the fetch fails', async () => {
        vi.mocked(controller.getPlaylistSongList).mockRejectedValueOnce(new Error('502'));
        await runPlaylistSongsSweep(ctx('playlists'), SERVER);

        expect(await cachedSongs()).toEqual(['old']);
    });
});

describe('runFavoritesSweep', () => {
    beforeEach(async () => {
        jf.AlbumArtist = [];
        await db.favorites.put({
            IsFavorite: true,
            ItemId: 'x',
            ItemType: 'Album',
        } as never);
    });

    it('drops the last favourite once the server reports none', async () => {
        await runFavoritesSweep(ctx('favorites'), SERVER);
        expect(await db.favorites.count()).toBe(0);
    });

    it('keeps favourites when an empty page comes without a total of 0', async () => {
        vi.mocked(controller.getAlbumList).mockResolvedValue(undefined as never);
        await runFavoritesSweep(ctx('favorites'), SERVER);
        expect(await db.favorites.count()).toBe(1);
    });
});
