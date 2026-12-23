// Dexie schema v15: `Kind` on artists is multi-entry, so one row can be listed
// as an album artist and as a song artist. Rows written before v15 hold a plain
// string and must stay listed until the re-sync rewrites them.

import 'fake-indexeddb/auto';
import type { AlbumArtist } from '/@/shared/types/domain-types';

import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';

import { LibraryCacheDb } from './db';
import { putArtistRows, toCachedArtistRow } from './row-mappers';

const DB_NAME = 'feishin-cache:test-server-v15:test-user';
const row = (id: string, kind: 'AlbumArtist' | 'Artist') =>
    toCachedArtistRow({ id, name: id } as AlbumArtist, kind);

let db: LibraryCacheDb;

const idsOf = async (kind: string) =>
    (await db.artists.where('Kind').equals(kind).primaryKeys()).sort();

afterEach(async () => {
    db.close();
    await Dexie.delete(DB_NAME);
});

describe('Dexie v15 artists Kind index', () => {
    it('keeps rows from v14 listed under their single kind', async () => {
        const legacy = new Dexie(DB_NAME);
        legacy.version(14).stores({
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
        });
        await legacy.open();
        await legacy.table('artists').bulkPut([row('a', 'AlbumArtist'), row('b', 'Artist')]);
        legacy.close();

        db = new LibraryCacheDb(DB_NAME);
        await db.open();

        expect(await idsOf('AlbumArtist')).toEqual(['a']);
        expect(await idsOf('Artist')).toEqual(['b']);

        await putArtistRows(db, [row('a', 'Artist')]);
        expect(await idsOf('AlbumArtist')).toEqual(['a']);
        expect(await idsOf('Artist')).toEqual(['a', 'b']);
    });
});

describe('putArtistRows', () => {
    it('merges the kinds of an id that appears twice in one page', async () => {
        db = new LibraryCacheDb(DB_NAME);
        await db.open();
        await putArtistRows(db, [row('a', 'AlbumArtist'), row('a', 'Artist')]);

        expect(await idsOf('AlbumArtist')).toEqual(['a']);
        expect(await idsOf('Artist')).toEqual(['a']);
    });

    it('does not let a detail page change the kind of a cached artist', async () => {
        db = new LibraryCacheDb(DB_NAME);
        await db.open();
        await putArtistRows(db, [row('a', 'Artist')]);
        await putArtistRows(db, [{ ...row('a', 'AlbumArtist'), Name: 'new' }], true);

        expect(await idsOf('AlbumArtist')).toEqual([]);
        expect((await db.artists.get('a'))?.Name).toBe('new');
    });
});
