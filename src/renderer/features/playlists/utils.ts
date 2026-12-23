import { nanoid } from 'nanoid/non-secure';

import { NDSongQueryFields } from '/@/shared/api/navidrome/navidrome-types';
import { Album, LibraryItem, Song } from '/@/shared/types/domain-types';
import { QueryBuilderGroup } from '/@/shared/types/types';

export type PlaylistAlbumRow = Album & { _playlistSongs?: Song[] };

// Strip the song filename off the end of song.path so it points at the
// containing folder. The album-list FS-name override expects album.path
// to be the album folder, not a track file inside it.
const albumFolderPathFromSongPath = (path?: null | string): null | string => {
    if (!path) return null;
    const segments = path.split(/[/\\]/);
    if (segments.length < 2) return null;
    return segments.slice(0, -1).join('/');
};

type PlaylistEntry = { id: string; playlistItemId?: string };

export function playlistSongsToAlbums(songs: Song[]): PlaylistAlbumRow[] {
    if (songs.length === 0) return [];

    const rows: PlaylistAlbumRow[] = [];
    let group: Song[] = [songs[0]];
    let prevAlbumId = songs[0].albumId;

    const pushRow = (song: Song, groupSongs: Song[]) => {
        const lastPlayedDates = groupSongs
            .map((s) => s.lastPlayedAt)
            .filter((d): d is string => d !== null);
        rows.push({
            _itemType: LibraryItem.ALBUM,
            _playlistSongs: groupSongs,
            _serverId: song._serverId,
            _serverType: song._serverType,
            albumArtistName: song.albumArtistName,
            albumArtists: song.albumArtists,
            artists: song.artists,
            blurHash: null,
            comment: song.comment,
            createdAt: song.createdAt,
            discs: null,
            dominantColor: null,
            duration: groupSongs.reduce((total, s) => total + s.duration, 0),
            explicitStatus: song.explicitStatus,
            gain: null,
            genres: song.genres,
            id: song.albumId,
            imageId: song.albumId ?? song.imageId,
            imageUrl: song.imageUrl,
            isCompilation: song.compilation,
            lastPlayedAt:
                lastPlayedDates.length > 0
                    ? lastPlayedDates.reduce((a, b) => (a > b ? a : b))
                    : null,
            mbzId: null,
            mbzReleaseGroupId: null,
            missing: null,
            name: song.album ?? '',
            originalDate: null,
            originalYear: null,
            participants: song.participants,
            path: albumFolderPathFromSongPath(song.path),
            peak: null,
            playCount: groupSongs.reduce((total, s) => total + s.playCount, 0),
            ratedAt: null,
            recordLabels: [],
            releaseDate: song.releaseDate,
            releaseType: null,
            releaseTypes: [],
            releaseYear: song.releaseYear,
            size: null,
            songCount: groupSongs.length,
            sortName: song.album ?? '',
            starredAt: null,
            tags: song.tags,
            thumbHash: null,
            trackYearRange: null,
            updatedAt: song.updatedAt,
            userFavorite: false,
            userRating: null,
            version: null,
        });
    };

    for (let i = 1; i < songs.length; i++) {
        const song = songs[i];
        if (song.albumId === prevAlbumId) {
            group.push(song);
        } else {
            pushRow(group[0], group);
            group = [song];
            prevAlbumId = song.albumId;
        }
    }
    pushRow(group[0], group);

    return rows;
}

// Per-entry id of a playlist row. A song can appear in a playlist more than
// once, so `id` alone does not identify the row; the backend's entry id does.
export const playlistEntryId = (item: PlaylistEntry): string => item.playlistItemId || item.id;

// Brings an edit-mode list up to date with the server without losing unsaved
// reordering: rows keep their local order, removed songs drop out, new ones are
// appended. Server entries are used so positional entry ids stay correct.
export function reconcilePlaylistItems<T extends { id: string }>(
    localItems: T[],
    serverItems: T[],
): T[] {
    const unused = new Map<string, T[]>();
    for (const item of serverItems) {
        const entries = unused.get(item.id);
        if (entries) entries.push(item);
        else unused.set(item.id, [item]);
    }

    const kept = localItems
        .map((item) => unused.get(item.id)?.shift())
        .filter((item): item is T => item !== undefined);
    const keptSet = new Set(kept);

    return [...kept, ...serverItems.filter((item) => !keptSet.has(item))];
}

// Pure reorder helper shared by the playlist edit-mode tracklist. Given the
// current ordered list of items (matched by `playlistEntryId`), a set of source
// entry ids being moved, the drop target entry id and the drop edge, returns
// the new ordering. Multi-select moves keep the relative order of the sources.
export function reorderPlaylistItems<T extends PlaylistEntry>(
    items: T[],
    sourceIds: string[],
    targetId: string,
    edge: 'bottom' | 'top',
): T[] {
    const currentIds = items.map(playlistEntryId);

    const targetIndex = currentIds.indexOf(targetId);
    if (targetIndex === -1) {
        return items;
    }

    const idsWithoutSources = currentIds.filter((id) => !sourceIds.includes(id));

    const sourcesBeforeTarget = sourceIds.filter((id) => {
        const sourceIndex = currentIds.indexOf(id);
        return sourceIndex !== -1 && sourceIndex < targetIndex;
    }).length;

    const insertIndexInFiltered =
        edge === 'top' ? targetIndex - sourcesBeforeTarget : targetIndex - sourcesBeforeTarget + 1;

    const insertIndex = Math.max(0, Math.min(insertIndexInFiltered, idsWithoutSources.length));

    const reorderedIds = [
        ...idsWithoutSources.slice(0, insertIndex),
        ...sourceIds,
        ...idsWithoutSources.slice(insertIndex),
    ];

    const itemMap = new Map(items.map((item) => [playlistEntryId(item), item]));

    return reorderedIds
        .map((id) => itemMap.get(id))
        .filter((item): item is T => item !== undefined);
}

const BOOLEAN_FIELDS = NDSongQueryFields.filter((field) => field.type === 'boolean').map(
    (field) => field.value,
);

// The builder holds boolean rule values as 'true' / 'false' strings.
const toNDValue = (field: string, value: any) =>
    BOOLEAN_FIELDS.includes(field) ? value === 'true' : value;

export const parseQueryBuilderChildren = (groups: QueryBuilderGroup[], data: any[]) => {
    if (groups.length === 0) {
        return data;
    }

    const filterGroups: any[] = [];

    for (const group of groups) {
        const rootType = group.type;
        const query: any = {
            [rootType]: [],
        };

        for (const rule of group.rules) {
            if (rule.field && rule.operator) {
                const [table, field] = rule.field.split('.');
                const operator = mapDatePickerOperatorToApi(rule.operator);
                const value =
                    field !== 'releaseDate' ? toNDValue(table, rule.value) : new Date(rule.value);

                switch (table) {
                    default:
                        query[rootType].push({
                            [operator]: {
                                [table]: value,
                            },
                        });
                        break;
                }
            }
        }

        if (group.group.length > 0) {
            const b = parseQueryBuilderChildren(group.group, data);
            b.forEach((c) => query[rootType].push(c));
        }

        data.push(query);
        filterGroups.push(query);
    }

    return filterGroups;
};

// Convert QueryBuilderGroup to default query
export const convertQueryGroupToNDQuery = (filter: QueryBuilderGroup) => {
    const rootQueryType = filter.type;
    const rootQuery = {
        [rootQueryType]: [] as any[],
    };

    for (const rule of filter.rules) {
        if (rule.field && rule.operator) {
            const [field] = rule.field.split('.');
            const operator = mapDatePickerOperatorToApi(rule.operator);
            const value = toNDValue(field, rule.value);

            switch (field) {
                default:
                    rootQuery[rootQueryType].push({
                        [operator]: {
                            [field]: value,
                        },
                    });
                    break;
            }
        }
    }

    const groups = parseQueryBuilderChildren(filter.group, []);
    for (const group of groups) {
        rootQuery[rootQueryType].push(group);
    }

    return rootQuery;
};

// Convert default query to QueryBuilderGroup
export const convertNDQueryToQueryGroup = (query: Record<string, any>) => {
    const rootType = Object.keys(query)[0];
    const rootGroup: QueryBuilderGroup = {
        group: [],
        rules: [],
        type: rootType as 'all' | 'any',
        uniqueId: nanoid(),
    };

    for (const rule of query[rootType]) {
        if (rule.any || rule.all) {
            const group = convertNDQueryToQueryGroup(rule);
            rootGroup.group.push(group);
        } else {
            let operator = Object.keys(rule)[0];
            const field = Object.keys(rule[operator])[0];
            let value = rule[operator][field];

            // Convert boolean values to string
            if (BOOLEAN_FIELDS.includes(field)) {
                value = value.toString();
            }

            // Use date-picker operator in UI when value is date-like (e.g. YYYY-MM-DD); otherwise keep API operator
            operator = mapApiOperatorToDatePicker(operator, value);

            rootGroup.rules.push({
                field,
                operator,
                uniqueId: nanoid(),
                value,
            });
        }
    }

    return rootGroup;
};

const DATE_STRING_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isDateLikeValue(value: unknown): boolean {
    if (value instanceof Date) return true;
    if (typeof value === 'string') return DATE_STRING_REGEX.test(value.trim());
    return false;
}

function isDateRangeValue(value: unknown): value is [null | string, null | string] {
    if (!Array.isArray(value) || value.length !== 2) return false;
    const [a, b] = value;
    return (a == null || isDateLikeValue(a)) && (b == null || isDateLikeValue(b));
}

function mapApiOperatorToDatePicker(operator: string, value: unknown): string {
    if (operator === 'before' && isDateLikeValue(value)) return 'beforeDate';
    if (operator === 'after' && isDateLikeValue(value)) return 'afterDate';
    if (operator === 'inTheRange' && isDateRangeValue(value)) return 'inTheRangeDate';
    return operator;
}

function mapDatePickerOperatorToApi(operator: string): string {
    if (operator === 'beforeDate') return 'before';
    if (operator === 'afterDate') return 'after';
    if (operator === 'inTheRangeDate') return 'inTheRange';
    return operator;
}
