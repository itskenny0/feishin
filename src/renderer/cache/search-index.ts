// Shared core of the local search index, used both by the search worker
// (search-index.worker.ts) and by the main-thread fallback in search.ts.
//
// The index holds a SLIM entry per row - the row id plus the two strings Fuse
// matches on - never the full Payload. A 29k-song library kept ~50 MB of
// payloads alive on the main heap just so a hit could return its object;
// search.ts now maps the handful of hit ids back to payloads with one
// `bulkGet`.

import type { Table } from 'dexie';

import Fuse from 'fuse.js';

import { readInBatches } from './read-in-batches';

export interface IndexedRow {
    Id: string;
    Payload?: { albumArtists?: { name?: string }[]; name?: string };
}

export type SearchEntity = 'albums' | 'artists' | 'songs';

export interface SearchEntry {
    artist: string;
    id: string;
    name: string;
}

const KEYS = {
    albums: [
        { name: 'name', weight: 0.7 },
        { name: 'artist', weight: 0.3 },
    ],
    // Global search lists album artists only; the 10k+ song-artist rows
    // (Kind 'Artist') stay out of the index.
    artists: [{ name: 'name', weight: 1 }],
    songs: [
        { name: 'name', weight: 0.6 },
        { name: 'artist', weight: 0.4 },
    ],
} satisfies Record<SearchEntity, { name: keyof SearchEntry; weight: number }[]>;

// Threshold 0.3 is intentionally tight: global search should feel precise,
// not fuzzy-permissive. Only the two short strings per entry are walked.
export const createSearchFuse = (entity: SearchEntity, entries: SearchEntry[]): Fuse<SearchEntry> =>
    new Fuse(entries, {
        ignoreLocation: true,
        keys: KEYS[entity],
        threshold: 0.3,
        useExtendedSearch: false,
    });

const toEntry = (row: IndexedRow): SearchEntry => ({
    artist: row.Payload?.albumArtists?.[0]?.name ?? '',
    id: row.Id,
    name: row.Payload?.name ?? '',
});

/**
 * Read every indexable row of `entity` in batches and project each to a slim
 * entry, so at most one batch of full payloads is alive at a time (the few
 * thousand album artists come in one read, through the Kind index).
 * `yieldBetweenBatches` lets a main-thread caller keep input and paint
 * responsive between batch deserializations. Returns null as soon as
 * `isCurrent()` turns false (the DB switched or the index was reset), so a
 * stale build is discarded instead of installed.
 */
export const readSearchEntries = async (
    table: Table<IndexedRow, string>,
    entity: SearchEntity,
    isCurrent: () => boolean,
    yieldBetweenBatches: boolean,
): Promise<null | SearchEntry[]> => {
    const batches =
        entity === 'artists'
            ? [await table.where('Kind').equals('AlbumArtist').toArray()]
            : readInBatches(table);
    const entries: SearchEntry[] = [];
    for await (const batch of batches) {
        if (!isCurrent()) return null;
        for (const row of batch) entries.push(toEntry(row));
        if (yieldBetweenBatches) {
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 0);
            });
        }
    }
    return entries;
};
