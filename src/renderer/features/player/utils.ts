import { QueryClient } from '@tanstack/react-query';
import uniqBy from 'lodash/uniqBy';

import { api } from '/@/renderer/api';
import { collectAdaptivePaged } from '/@/renderer/api/paged-fetch';
import { queryKeys } from '/@/renderer/api/query-keys';
import { getActiveCacheDbFor } from '/@/renderer/cache/db';
import { albumQueries } from '/@/renderer/features/albums/api/album-api';
import { folderQueries } from '/@/renderer/features/folders/api/folder-api';
import { readAllSongsFromCache, songsQueries } from '/@/renderer/features/songs/api/songs-api';
import { PlayerFilter, useSettingsStore } from '/@/renderer/store';
import { logger } from '/@/renderer/utils/logger';
import { resolveSongPath } from '/@/renderer/utils/resolve-song-path';
import { sortSongList } from '/@/shared/api/utils';
import {
    FolderResponse,
    PlaylistSongListQueryClientSide,
    PlaylistSongListResponse,
    Song,
    SongDetailQuery,
    SongListQuery,
    SongListResponse,
    SongListSort,
    SortOrder,
} from '/@/shared/types/domain-types';

export const getPlaylistSongsById = async (args: {
    id: string;
    query?: Partial<PlaylistSongListQueryClientSide>;
    queryClient: QueryClient;
    serverId: string;
}): Promise<PlaylistSongListResponse> => {
    const { id, query, queryClient, serverId } = args;

    // Assemble the full playlist from fetchPlaylistSongsBatch's adaptively
    // paged, limit+startIndex batches instead of one unbounded request — a
    // playlist with thousands of tracks used to ask the server for all of
    // them in a single call, which hangs/ERR_NETWORKs on a slow server
    // (same bug class fixed for offline enumeration in
    // cache/offline/enumerate.ts). fetchPlaylistSongsBatch already tries
    // the local cache (db.playlistSongs) before the network per batch, so
    // that cached/offline read-through is preserved per page.
    const items = await collectAdaptivePaged<Song>(
        (startIndex, limit) =>
            fetchPlaylistSongsBatch({
                limit,
                playlistId: id,
                queryClient,
                serverId,
                startIndex,
            }).then((page) => page.items),
        { label: `playlist:${id}` },
    );

    const sortedItems = sortSongList(
        items,
        query?.sortBy || SongListSort.ID,
        query?.sortOrder || SortOrder.ASC,
    );

    return {
        items: sortedItems,
        startIndex: 0,
        totalRecordCount: sortedItems.length,
    };
};

/**
 * Fetch a single batch of playlist songs by index range. Used by the
 * streaming play-playlist path that starts playback after a small first
 * batch lands and fetches the remainder in the background.
 */
export const fetchPlaylistSongsBatch = async (args: {
    limit: number;
    playlistId: string;
    queryClient: QueryClient;
    serverId: string;
    startIndex: number;
}) => {
    const { limit, playlistId, queryClient, serverId, startIndex } = args;
    // Distinct from the whole-playlist cache key so a streamed-batch
    // result doesn't satisfy a later full-playlist fetch with partial
    // data, and vice versa.
    const queryKey = [
        ...queryKeys.playlists.songList(serverId, playlistId),
        'batch',
        startIndex,
        limit,
    ];
    const res = await queryClient.fetchQuery({
        gcTime: 1000 * 60,
        queryFn: async ({ signal }) => {
            // Read just this range from the cache when it holds the playlist.
            // [PlaylistId+ListOrder] is the primary key and ListOrder counts
            // up from 0, so the range is the batch, already in order.
            try {
                const db = getActiveCacheDbFor(serverId);
                const total = await db?.playlistSongs
                    .where('PlaylistId')
                    .equals(playlistId)
                    .count();
                if (db && total) {
                    const rows = await db.playlistSongs
                        .where('[PlaylistId+ListOrder]')
                        .between([playlistId, startIndex], [playlistId, startIndex + limit])
                        .toArray();
                    return {
                        items: rows.map((r) => r.SongPayload),
                        startIndex,
                        totalRecordCount: total,
                    };
                }
            } catch {
                /* fall through to network */
            }
            return api.controller.getPlaylistSongList({
                apiClientProps: { serverId, signal },
                query: { id: playlistId, limit, startIndex },
            });
        },
        queryKey,
        staleTime: 1000 * 60,
    });
    return res;
};

/**
 * Resolve explicit song ids to full Song objects (pinned songs on the
 * homepage, play-by-id). Fetches each id through songsQueries.detail so the
 * result shares the detail cache; preserves the caller's id order.
 */
export const getSongsByIds = async (args: {
    id: string[];
    queryClient: QueryClient;
    serverId: string;
}): Promise<SongListResponse> => {
    const { id, queryClient, serverId } = args;

    // Parallel per-id fetches — pins are few, and serial awaits made
    // multi-pin enqueues pay N round-trips back-to-back.
    const fetched = await Promise.all(
        id.map((songId) =>
            queryClient.fetchQuery({
                ...songsQueries.detail({
                    query: { id: songId },
                    serverId,
                }),
            }),
        ),
    );
    const items = fetched.filter((song): song is Song => Boolean(song)) as Song[];

    return {
        items,
        startIndex: 0,
        totalRecordCount: items.length,
    };
};

export const getAlbumSongsById = async (args: {
    id: string[];
    orderByIds?: boolean;
    query?: Partial<SongListQuery>;
    queryClient: QueryClient;
    serverId: string;
}): Promise<SongListResponse> => {
    const { id, queryClient, serverId } = args;

    // Route through the album-detail endpoint per album rather than
    // getSongList({ albumIds }). The Jellyfin getSongList path uses
    // AlbumIds + Recursive, which is unreliable on some libraries and
    // can return only a fraction of an album's tracks. The album-detail
    // endpoint uses ParentId, which gives the album's direct audio
    // children consistently. Reusing albumQueries.detail also lets us
    // share its cache with the album-detail page.
    //
    // Each album is assembled from adaptively-paged limit+startIndex
    // requests instead of one unbounded fetch — a large box set used to
    // ask for every track in a single call, which hangs/ERR_NETWORKs on a
    // slow server.
    const items: Song[] = [];

    for (const albumId of id) {
        const albumSongs = await collectAdaptivePaged<Song>(
            async (startIndex, limit) => {
                const album = await queryClient.fetchQuery({
                    ...albumQueries.detail({
                        query: { id: albumId, limit, startIndex },
                        serverId,
                    }),
                });

                return album?.songs ?? [];
            },
            { label: `album:${albumId}` },
        );

        items.push(...albumSongs);
    }

    return {
        items,
        startIndex: 0,
        totalRecordCount: items.length,
    };
};

// Every song matching `filter`, for the genre/artist/albumArtist lookups below
// and for playing a whole song list.
// `filter` must already carry a concrete sortBy/sortOrder. The cache answers in
// one pass; on a miss the server is paged via collectAdaptivePaged instead of
// one unbounded request (the "big genre/artist hangs on a slow server" bug).
// Pages go straight to the controller so a failed one throws and is retried
// smaller, where songsQueries.list would report it as an empty last page. One
// that keeps failing is an error: queued or added to a playlist, a list that was
// cut short would pass for the whole one.
export const collectSongList = async (
    queryClient: QueryClient,
    serverId: string,
    filter: Omit<SongListQuery, 'limit' | 'startIndex'>,
    label: string,
    signal?: AbortSignal,
): Promise<Song[]> => {
    const cached = await readAllSongsFromCache(serverId, filter);
    if (cached) return cached;

    return collectAdaptivePaged<Song>(
        (startIndex, limit) => {
            const query = { ...filter, limit, startIndex };
            return queryClient
                .fetchQuery({
                    gcTime: 1000 * 60,
                    // Offline a page must fail, not wait for the connection.
                    networkMode: 'always',
                    queryFn: ({ signal }) =>
                        api.controller.getSongList({
                            apiClientProps: { serverId, signal },
                            query,
                        }),
                    queryKey: queryKeys.songs.list(serverId, query),
                    retry: false,
                    staleTime: 1000 * 60,
                })
                .then((res) => {
                    if (!res) throw new Error('song list has no response');
                    return res.items;
                });
        },
        { label, signal, strictTotal: () => 0 },
    );
};

export const getGenreSongsById = async (args: {
    id: string[];
    orderByIds?: boolean;
    query?: Partial<SongListQuery>;
    queryClient: QueryClient;
    serverId: string;
}) => {
    const { id, query, queryClient, serverId } = args;

    const items: Song[] = [];

    for (const genreId of id) {
        const genreItems = await collectSongList(
            queryClient,
            serverId,
            {
                genreIds: [genreId],
                sortBy: SongListSort.GENRE,
                sortOrder: SortOrder.ASC,
                ...query,
            },
            `genre:${genreId}`,
        );

        items.push(...genreItems);
    }

    // A song tagged with several of the genres comes back for each; queue it once.
    const uniqueItems = uniqBy(items, 'id');
    return {
        items: uniqueItems,
        startIndex: 0,
        totalRecordCount: uniqueItems.length,
    } satisfies SongListResponse;
};

export const getAlbumArtistSongsById = async (args: {
    id: string[];
    orderByIds?: boolean;
    query?: Partial<SongListQuery>;
    queryClient: QueryClient;
    serverId: string;
}) => {
    const { id, query, queryClient, serverId } = args;

    const items: Song[] = [];

    for (const albumArtistId of id || []) {
        const albumArtistItems = await collectSongList(
            queryClient,
            serverId,
            {
                albumArtistIds: [albumArtistId],
                sortBy: SongListSort.ALBUM_ARTIST,
                sortOrder: SortOrder.ASC,
                ...query,
            },
            `albumArtist:${albumArtistId}`,
        );

        items.push(...albumArtistItems);
    }

    // A collaboration comes back for each of its artists; queue it once.
    const uniqueItems = uniqBy(items, 'id');
    return {
        items: uniqueItems,
        startIndex: 0,
        totalRecordCount: uniqueItems.length,
    } satisfies SongListResponse;
};

export const getArtistSongsById = async (args: {
    id: string[];
    query?: Partial<SongListQuery>;
    queryClient: QueryClient;
    serverId: string;
}) => {
    const { id, query, queryClient, serverId } = args;

    const items: Song[] = [];

    for (const artistId of id) {
        const artistItems = await collectSongList(
            queryClient,
            serverId,
            {
                artistIds: [artistId],
                sortBy: SongListSort.ALBUM,
                sortOrder: SortOrder.ASC,
                ...query,
            },
            `artist:${artistId}`,
        );

        items.push(...artistItems);
    }

    // A collaboration comes back for each of its artists; queue it once.
    const uniqueItems = uniqBy(items, 'id');
    return {
        items: uniqueItems,
        startIndex: 0,
        totalRecordCount: uniqueItems.length,
    } satisfies SongListResponse;
};

export const getSongsByQuery = async (args: {
    query?: Partial<SongListQuery>;
    queryClient: QueryClient;
    serverId: string;
}) => {
    const { query, queryClient, serverId } = args;

    const queryFilter: SongListQuery = {
        sortBy: SongListSort.ALBUM,
        sortOrder: SortOrder.ASC,
        startIndex: 0,
        ...query,
    };

    const res = await queryClient.fetchQuery({
        ...songsQueries.list({ query: queryFilter, serverId }),
        gcTime: 1000 * 60,
        staleTime: 1000 * 60,
    });

    return res;
};

export const getSongsByFolder = async (args: {
    id: string[];
    orderByIds?: boolean;
    query?: Partial<SongListQuery>;
    queryClient: QueryClient;
    serverId: string;
}) => {
    const { id, queryClient, serverId } = args;

    // Unlike getSongList/getAlbumDetail, the folder-listing endpoint
    // (FolderQuery/getFolder) has no limit/startIndex — it always returns a
    // directory level's full children in one response, so there's no page
    // size to shrink here. Still route each per-folder fetch through
    // collectAdaptivePaged so a transient failure on a slow/overloaded
    // server is retried with backoff instead of failing the whole
    // recursive walk outright, mirroring the resilience the other entity
    // types get. The startIndex > 0 short-circuit stops the pager after
    // that single page so it can never re-fetch (and re-append) the same
    // folder's contents.
    const fetchFolderWithRetry = async (folderId: string): Promise<FolderResponse | undefined> => {
        const [folder] = await collectAdaptivePaged<FolderResponse>(
            async (startIndex) => {
                if (startIndex > 0) return [];
                const result = await queryClient.fetchQuery({
                    ...folderQueries.folder({
                        query: {
                            id: folderId,
                            sortBy: SongListSort.ID,
                            sortOrder: SortOrder.ASC,
                        },
                        serverId,
                    }),
                    gcTime: 0,
                    staleTime: 0,
                });
                return [result];
            },
            { label: `folder:${folderId}` },
        );
        return folder;
    };

    const collectSongsFromFolder = async (folderId: string): Promise<Song[]> => {
        const folderSongs: Song[] = [];
        const folder = await fetchFolderWithRetry(folderId);

        if (folder?.children?.songs) {
            folderSongs.push(...folder.children.songs);
        }

        if (folder?.children?.folders) {
            for (const subFolder of folder.children.folders) {
                const subFolderSongs = await collectSongsFromFolder(subFolder.id);
                folderSongs.push(...subFolderSongs);
            }
        }

        return folderSongs;
    };

    const data: SongListResponse = {
        items: [],
        startIndex: 0,
        totalRecordCount: 0,
    };

    // Process folders sequentially to maintain order
    for (const folderId of id) {
        const folderSongs = await collectSongsFromFolder(folderId);
        data.items.push(...folderSongs);
        data.totalRecordCount = (data.totalRecordCount || 0) + folderSongs.length;
    }

    return data;
};

export const getSongById = async (args: {
    id: string;
    queryClient: QueryClient;
    serverId: string;
}): Promise<SongListResponse> => {
    const { id, queryClient, serverId } = args;

    const queryFilter: SongDetailQuery = { id };

    const res = await queryClient.fetchQuery({
        ...songsQueries.detail({ query: queryFilter, serverId }),
        gcTime: 1000 * 60,
        staleTime: 1000 * 60,
    });

    if (!res) throw new Error('Song not found');

    return {
        items: [res],
        startIndex: 0,
        totalRecordCount: 1,
    };
};

const getSongFieldValue = (song: Song, field: string): boolean | null | number | string => {
    switch (field) {
        case 'albumArtist':
            return song.albumArtists?.[0]?.name || '';
        case 'artist':
            return song.artistName || song.artists?.[0]?.name || '';
        case 'duration':
            return song.duration;
        case 'favorite':
            return song.userFavorite;
        case 'genre':
            return song.genres?.[0]?.name || '';
        case 'name':
            return song.name;
        case 'note':
            return song.comment || '';
        case 'path':
            return resolveSongPath(song.path) || '';
        case 'playCount':
            return song.playCount;
        case 'rating':
            return song.userRating || 0;
        case 'releaseYear':
            return song.releaseYear || 0;
        case 'year':
            return song.year || 0;
        default:
            return null;
    }
};

const matchesFilter = (song: Song, filter: PlayerFilter): boolean => {
    const songValue = getSongFieldValue(song, filter.field);
    const filterValue = filter.value;

    // Handle null/undefined values
    if (songValue === null || songValue === undefined) {
        return false;
    }

    switch (filter.operator) {
        case 'contains':
            return String(songValue).toLowerCase().includes(String(filterValue).toLowerCase());
        case 'endsWith':
            return String(songValue).toLowerCase().endsWith(String(filterValue).toLowerCase());
        case 'is':
            return String(songValue).toLowerCase() === String(filterValue).toLowerCase();
        case 'isNot':
            return String(songValue).toLowerCase() !== String(filterValue).toLowerCase();
        case 'lt':
            return Number(songValue) < Number(filterValue);
        case 'notContains':
            return !String(songValue).toLowerCase().includes(String(filterValue).toLowerCase());
        case 'regex': {
            try {
                const regex = new RegExp(String(filterValue), 'i');
                return regex.test(String(songValue));
            } catch {
                // Invalid regex pattern, don't match
                return false;
            }
        }
        case 'gt':
            return Number(songValue) > Number(filterValue);
        case 'startsWith':
            return String(songValue).toLowerCase().startsWith(String(filterValue).toLowerCase());
        default:
            // An operator this filter doesn't support must not exclude every song.
            return false;
    }
};

export const filterSongsByPlayerFilters = (songs: Song[], filters: PlayerFilter[]): Song[] => {
    // Filter out invalid filters (missing field, operator, or value)
    const validFilters = filters.filter(
        (filter) =>
            Boolean(filter.isEnabled) &&
            filter.field &&
            filter.operator &&
            filter.value !== undefined &&
            filter.value !== null &&
            filter.value !== '',
    );

    // If no valid filters, return all songs
    if (validFilters.length === 0) {
        return songs;
    }

    // Track filtered songs and their matching conditions
    const filteredSongs: Array<{ filter: PlayerFilter; song: Song }> = [];

    // Filter OUT songs that match any of the filters (exclude matching songs)
    const filtered = songs.filter((song) => {
        const matchingFilter = validFilters.find((filter) => matchesFilter(song, filter));
        if (matchingFilter) {
            filteredSongs.push({ filter: matchingFilter, song });
            return false;
        }
        return true;
    });

    if (filteredSongs.length > 0) {
        logger.info('Player filters applied', {
            filteredCount: filteredSongs.length,
            filteredSongs: filteredSongs.map(({ filter, song }) => ({
                artist: song.artistName,
                condition: {
                    field: filter.field,
                    operator: filter.operator,
                    value: filter.value,
                },
                songId: song.id,
                songName: song.name,
            })),
            originalCount: songs.length,
            remainingCount: filtered.length,
        });
    }

    return filtered;
};

export const getPlayerFiltersAndFilterSongs = (songs: Song[]): Song[] => {
    const state = useSettingsStore.getState();
    const filters = state.playback.filters;
    return filterSongsByPlayerFilters(songs, filters);
};
