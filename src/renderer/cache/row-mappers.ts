// Cache row converters — share the mapping between a server-side payload
// and the Dexie row shape across feature/api factories and the in-feature
// cached query hooks. Both paths need to write to the same Dexie tables
// with consistent shapes, but they live in different feature directories;
// keeping the mappers in the cache module is the easiest single source of
// truth.

import type {
    Album,
    AlbumArtist,
    Artist,
    Genre,
    Playlist,
    Song,
} from '/@/shared/types/domain-types';

import type { LibraryCacheDb } from './db';
import type { CachedAlbum, CachedArtist, CachedGenre, CachedPlaylist, CachedSong } from './types';

import { songCoverId } from '/@/shared/utils/song-cover-id';

const nowMs = (): number => Date.now();

export const toCachedAlbumRow = (album: Album): CachedAlbum => ({
    __cachedAt: nowMs(),
    AlbumArtistId: album.albumArtists?.[0]?.id ?? '',
    DateLastSaved: album.updatedAt ?? '',
    GenreIds: (album.genres ?? []).map((g) => g.id),
    Id: album.id,
    Payload: album,
    ProductionYear: album.releaseYear ?? undefined,
    SortName: album.sortName ?? (album.name ?? '').toLowerCase(),
});

export const toCachedArtistRow = (
    artist: AlbumArtist | Artist,
    kind: 'AlbumArtist' | 'Artist',
): CachedArtist => ({
    __cachedAt: nowMs(),
    DateLastSaved: (artist as { updatedAt?: string }).updatedAt ?? '',
    Id: artist.id,
    Kind: kind,
    Name: artist.name,
    Payload: artist as AlbumArtist,
    SortName: (artist.name ?? '').toLowerCase(),
});

/**
 * Write artist rows without losing a kind the row already has. Every list page
 * only knows its own kind, and a plain put would drop the artist from the other
 * kind's list. Set `keepKind` for detail pages, which say nothing about the
 * kind: a cached row then keeps exactly the kinds it had.
 */
export const putArtistRows = (
    db: LibraryCacheDb,
    rows: CachedArtist[],
    keepKind = false,
): Promise<void> =>
    db.transaction('rw', db.artists, async () => {
        const kinds = new Map<string, CachedArtist['Kind']>();
        for (const row of await db.artists.bulkGet(rows.map((r) => r.Id))) {
            if (row) kinds.set(row.Id, row.Kind);
        }
        // One page can hold the same id twice (the sweep pads its last
        // album-artist page with song artists), so merge within the page too.
        for (const row of rows) {
            const known = kinds.get(row.Id);
            if (known && keepKind) continue;
            kinds.set(row.Id, [...new Set([known ?? [], row.Kind].flat())]);
        }
        await db.artists.bulkPut(rows.map((row) => ({ ...row, Kind: kinds.get(row.Id)! })));
    });

// Sparse-indexed: set only for songs whose own art is distinct from the album
// cover, so the thumbnail sweep can enumerate them key-only.
export const songOwnCoverId = (song: Song): string | undefined =>
    song.hasOwnCover ? songCoverId(song) : undefined;

export const toCachedSongRow = (song: Song): CachedSong => ({
    __cachedAt: nowMs(),
    AlbumArtistId: song.albumArtists?.[0]?.id,
    AlbumId: song.albumId,
    DateLastSaved: song.updatedAt ?? '',
    Id: song.id,
    IndexNumber: song.trackNumber,
    OwnCoverId: songOwnCoverId(song),
    ParentIndexNumber: song.discNumber,
    Payload: song,
});

export const toCachedPlaylistRow = (playlist: Playlist): CachedPlaylist => ({
    __cachedAt: nowMs(),
    DateLastSaved: playlist.updatedAt ?? '',
    Id: playlist.id,
    Payload: playlist,
    SortName: (playlist.name ?? '').toLowerCase(),
});

export const toCachedGenreRow = (genre: Genre): CachedGenre => ({
    __cachedAt: nowMs(),
    Id: genre.id,
    Name: genre.name,
    Payload: genre,
    SortName: (genre.name ?? '').toLowerCase(),
});
