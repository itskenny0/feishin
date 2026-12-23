import { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { useSortByFilter } from '/@/renderer/features/shared/hooks/use-sort-by-filter';
import { useCurrentServer } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { DropdownMenu } from '/@/shared/components/dropdown-menu/dropdown-menu';
import {
    AlbumArtistListSort,
    AlbumListSort,
    ArtistListSort,
    GenreListSort,
    LibraryItem,
    PlaylistListSort,
    RadioListSort,
    ServerType,
    SongListSort,
    SortOrder,
} from '/@/shared/types/domain-types';
import { ItemListKey } from '/@/shared/types/types';

interface ListSortByDropdownProps {
    defaultSortByValue: string;
    disabled?: boolean;
    itemType: LibraryItem;
    listKey: ItemListKey;
}

export const ListSortByDropdown = ({
    defaultSortByValue,
    disabled,
    itemType,
    listKey,
}: ListSortByDropdownProps) => {
    const server = useCurrentServer();
    const { t } = useTranslation();

    const { setSortBy, sortBy } = useSortByFilter(defaultSortByValue, listKey);

    const sortByKey =
        itemType && FILTERS[itemType][server.type].find((f) => f.value === sortBy)?.nameKey;
    const sortByLabel = sortByKey ? t(sortByKey) : '-';

    return (
        <DropdownMenu disabled={disabled} position="bottom-start">
            <DropdownMenu.Target>
                <Button disabled={disabled} variant="subtle">
                    {sortByLabel}
                </Button>
            </DropdownMenu.Target>
            <DropdownMenu.Dropdown>
                {FILTERS[itemType][server.type].map((f) => (
                    <DropdownMenu.Item
                        isSelected={f.value === sortBy}
                        key={`filter-${f.nameKey}`}
                        onClick={() => setSortBy(f.value)}
                        value={f.value}
                    >
                        {t(f.nameKey)}
                    </DropdownMenu.Item>
                ))}
            </DropdownMenu.Dropdown>
        </DropdownMenu>
    );
};

interface ListSortByDropdownControlledProps {
    disabled?: boolean;
    filters?: Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>;
    itemType: LibraryItem;
    setSortBy: Dispatch<SetStateAction<string>>;
    sortBy: string;
}

export const ListSortByDropdownControlled = ({
    disabled,
    filters,
    itemType,
    setSortBy,
    sortBy,
}: ListSortByDropdownControlledProps) => {
    const server = useCurrentServer();
    const { t } = useTranslation();

    const availableFilters = filters || (itemType && FILTERS[itemType]?.[server.type]) || [];

    const sortByKey = availableFilters.find((f) => f.value === sortBy)?.nameKey;
    const sortByLabel = sortByKey ? t(sortByKey) : '-';

    return (
        <DropdownMenu disabled={disabled} position="bottom-start">
            <DropdownMenu.Target>
                <Button disabled={disabled} variant="subtle">
                    {sortByLabel}
                </Button>
            </DropdownMenu.Target>
            <DropdownMenu.Dropdown>
                {availableFilters.map((f) => (
                    <DropdownMenu.Item
                        isSelected={f.value === sortBy}
                        key={`filter-${f.nameKey}`}
                        onClick={() => setSortBy(f.value)}
                        value={f.value}
                    >
                        {t(f.nameKey)}
                    </DropdownMenu.Item>
                ))}
            </DropdownMenu.Dropdown>
        </DropdownMenu>
    );
};

export const CLIENT_SIDE_SONG_FILTERS = [
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.defaultOrder',
        value: SongListSort.ID,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.album',
        value: SongListSort.ALBUM,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.albumArtist',
        value: SongListSort.ALBUM_ARTIST,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.artist',
        value: SongListSort.ARTIST,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.bpm',
        value: SongListSort.BPM,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.channels',
        value: SongListSort.CHANNELS,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.comment',
        value: SongListSort.COMMENT,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.duration',
        value: SongListSort.DURATION,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.isFavorited',
        value: SongListSort.FAVORITED,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.genre',
        value: SongListSort.GENRE,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.name',
        value: SongListSort.NAME,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.random',
        value: SongListSort.RANDOM,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.sortName',
        value: SongListSort.SORT_NAME,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.playCount',
        value: SongListSort.PLAY_COUNT,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.rating',
        value: SongListSort.RATING,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.recentlyAdded',
        value: SongListSort.RECENTLY_ADDED,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.recentlyPlayed',
        value: SongListSort.RECENTLY_PLAYED,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.releaseYear',
        value: SongListSort.RELEASE_YEAR,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.year',
        value: SongListSort.YEAR,
    },
];

export const CLIENT_SIDE_ALBUM_FILTERS = [
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.albumArtist',
        value: AlbumListSort.ALBUM_ARTIST,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.id',
        value: AlbumListSort.ID,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.duration',
        value: AlbumListSort.DURATION,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.favorited',
        value: AlbumListSort.FAVORITED,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.name',
        value: AlbumListSort.NAME,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.sortName',
        value: AlbumListSort.SORT_NAME,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.playCount',
        value: AlbumListSort.PLAY_COUNT,
    },
    {
        defaultOrder: SortOrder.ASC,
        nameKey: 'filter.random',
        value: AlbumListSort.RANDOM,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.rating',
        value: AlbumListSort.RATING,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.recentlyAdded',
        value: AlbumListSort.RECENTLY_ADDED,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.recentlyPlayed',
        value: AlbumListSort.RECENTLY_PLAYED,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.releaseDate',
        value: AlbumListSort.RELEASE_DATE,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.releaseYear',
        value: AlbumListSort.YEAR,
    },
    {
        defaultOrder: SortOrder.DESC,
        nameKey: 'filter.songCount',
        value: AlbumListSort.SONG_COUNT,
    },
];

const ALBUM_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.albumArtist',
            value: AlbumListSort.ALBUM_ARTIST,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.id',
            value: AlbumListSort.ID,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.communityRating',
            value: AlbumListSort.COMMUNITY_RATING,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.criticRating',
            value: AlbumListSort.CRITIC_RATING,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: AlbumListSort.NAME,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.playCount',
            value: AlbumListSort.PLAY_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.random',
            value: AlbumListSort.RANDOM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyAdded',
            value: AlbumListSort.RECENTLY_ADDED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.releaseDate',
            value: AlbumListSort.RELEASE_DATE,
        },
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.albumArtist',
            value: AlbumListSort.ALBUM_ARTIST,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.id',
            value: AlbumListSort.ID,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.artist',
            value: AlbumListSort.ARTIST,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.duration',
            value: AlbumListSort.DURATION,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.mostPlayed',
            value: AlbumListSort.PLAY_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: AlbumListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.random',
            value: AlbumListSort.RANDOM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.rating',
            value: AlbumListSort.RATING,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyAdded',
            value: AlbumListSort.RECENTLY_ADDED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyPlayed',
            value: AlbumListSort.RECENTLY_PLAYED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.songCount',
            value: AlbumListSort.SONG_COUNT,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.favorited',
            value: AlbumListSort.FAVORITED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.releaseYear',
            value: AlbumListSort.YEAR,
        },
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.albumArtist',
            value: AlbumListSort.ALBUM_ARTIST,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.id',
            value: AlbumListSort.ID,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.mostPlayed',
            value: AlbumListSort.PLAY_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: AlbumListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.random',
            value: AlbumListSort.RANDOM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyAdded',
            value: AlbumListSort.RECENTLY_ADDED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyPlayed',
            value: AlbumListSort.RECENTLY_PLAYED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.favorited',
            value: AlbumListSort.FAVORITED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.releaseYear',
            value: AlbumListSort.YEAR,
        },
    ],
};

const SONG_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.album',
            value: SongListSort.ALBUM,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.albumArtist',
            value: SongListSort.ALBUM_ARTIST,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.artist',
            value: SongListSort.ARTIST,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.duration',
            value: SongListSort.DURATION,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.playCount',
            value: SongListSort.PLAY_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: SongListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.random',
            value: SongListSort.RANDOM,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.recentlyAdded',
            value: SongListSort.RECENTLY_ADDED,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.recentlyPlayed',
            value: SongListSort.RECENTLY_PLAYED,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.releaseDate',
            value: SongListSort.RELEASE_DATE,
        },
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.album',
            value: SongListSort.ALBUM,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.albumArtist',
            value: SongListSort.ALBUM_ARTIST,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.artist',
            value: SongListSort.ARTIST,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.bpm',
            value: SongListSort.BPM,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.channels',
            value: SongListSort.CHANNELS,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.comment',
            value: SongListSort.COMMENT,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.duration',
            value: SongListSort.DURATION,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.isFavorited',
            value: SongListSort.FAVORITED,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.genre',
            value: SongListSort.GENRE,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: SongListSort.NAME,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.playCount',
            value: SongListSort.PLAY_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.random',
            value: SongListSort.RANDOM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.rating',
            value: SongListSort.RATING,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyAdded',
            value: SongListSort.RECENTLY_ADDED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyPlayed',
            value: SongListSort.RECENTLY_PLAYED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.releaseYear',
            value: SongListSort.RELEASE_YEAR,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.year',
            value: SongListSort.YEAR,
        },
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: SongListSort.NAME,
        },
    ],
};

const FOLDER_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.defaultOrder',
            value: SongListSort.ID,
        },
        ...(SONG_LIST_FILTERS[ServerType.JELLYFIN] || []),
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.defaultOrder',
            value: SongListSort.ID,
        },
        ...(SONG_LIST_FILTERS[ServerType.NAVIDROME] || []),
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.defaultOrder',
            value: SongListSort.ID,
        },
        ...(SONG_LIST_FILTERS[ServerType.SUBSONIC] || []),
    ],
};

const PLAYLIST_SONG_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: CLIENT_SIDE_SONG_FILTERS,
    [ServerType.NAVIDROME]: CLIENT_SIDE_SONG_FILTERS,
    [ServerType.SUBSONIC]: CLIENT_SIDE_SONG_FILTERS,
};

const ALBUM_ARTIST_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.album',
            value: AlbumArtistListSort.ALBUM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.duration',
            value: AlbumArtistListSort.DURATION,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: AlbumArtistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.random',
            value: AlbumArtistListSort.RANDOM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyAdded',
            value: AlbumArtistListSort.RECENTLY_ADDED,
        },
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.albumCount',
            value: AlbumArtistListSort.ALBUM_COUNT,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.isFavorited',
            value: AlbumArtistListSort.FAVORITED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.mostPlayed',
            value: AlbumArtistListSort.PLAY_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: AlbumArtistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.rating',
            value: AlbumArtistListSort.RATING,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.songCount',
            value: AlbumArtistListSort.SONG_COUNT,
        },
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.albumCount',
            value: AlbumArtistListSort.ALBUM_COUNT,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.isFavorited',
            value: AlbumArtistListSort.FAVORITED,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: AlbumArtistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.rating',
            value: AlbumArtistListSort.RATING,
        },
    ],
};

const ARTIST_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.album',
            value: ArtistListSort.ALBUM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.duration',
            value: ArtistListSort.DURATION,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: ArtistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.random',
            value: ArtistListSort.RANDOM,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyAdded',
            value: ArtistListSort.RECENTLY_ADDED,
        },
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.albumCount',
            value: ArtistListSort.ALBUM_COUNT,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.isFavorited',
            value: ArtistListSort.FAVORITED,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.mostPlayed',
            value: ArtistListSort.PLAY_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: ArtistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.rating',
            value: ArtistListSort.RATING,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.songCount',
            value: ArtistListSort.SONG_COUNT,
        },
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.albumCount',
            value: ArtistListSort.ALBUM_COUNT,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.isFavorited',
            value: ArtistListSort.FAVORITED,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: ArtistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.rating',
            value: ArtistListSort.RATING,
        },
    ],
};

const GENRE_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: GenreListSort.NAME,
        },
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.albumCount',
            value: GenreListSort.ALBUM_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: GenreListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.songCount',
            value: GenreListSort.SONG_COUNT,
        },
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.albumCount',
            value: GenreListSort.ALBUM_COUNT,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: GenreListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.songCount',
            value: GenreListSort.SONG_COUNT,
        },
    ],
};

const PLAYLIST_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.duration',
            value: PlaylistListSort.DURATION,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: PlaylistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.songCount',
            value: PlaylistListSort.SONG_COUNT,
        },
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.duration',
            value: PlaylistListSort.DURATION,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: PlaylistListSort.NAME,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.owner',
            value: PlaylistListSort.OWNER,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.isPublic',
            value: PlaylistListSort.PUBLIC,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.songCount',
            value: PlaylistListSort.SONG_COUNT,
        },
        {
            defaultOrder: SortOrder.DESC,
            nameKey: 'filter.recentlyUpdated',
            value: PlaylistListSort.UPDATED_AT,
        },
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: PlaylistListSort.NAME,
        },
    ],
};

const RADIO_LIST_FILTERS: Partial<
    Record<ServerType, Array<{ defaultOrder: SortOrder; nameKey: string; value: string }>>
> = {
    [ServerType.JELLYFIN]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.id',
            value: RadioListSort.ID,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: RadioListSort.NAME,
        },
    ],
    [ServerType.NAVIDROME]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.id',
            value: RadioListSort.ID,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: RadioListSort.NAME,
        },
    ],
    [ServerType.SUBSONIC]: [
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.id',
            value: RadioListSort.ID,
        },
        {
            defaultOrder: SortOrder.ASC,
            nameKey: 'filter.name',
            value: RadioListSort.NAME,
        },
    ],
};

const FILTERS: Partial<Record<LibraryItem, any>> = {
    [LibraryItem.ALBUM]: ALBUM_LIST_FILTERS,
    [LibraryItem.ALBUM_ARTIST]: ALBUM_ARTIST_LIST_FILTERS,
    [LibraryItem.ARTIST]: ARTIST_LIST_FILTERS,
    [LibraryItem.FOLDER]: FOLDER_LIST_FILTERS,
    [LibraryItem.GENRE]: GENRE_LIST_FILTERS,
    [LibraryItem.PLAYLIST]: PLAYLIST_LIST_FILTERS,
    [LibraryItem.PLAYLIST_SONG]: PLAYLIST_SONG_LIST_FILTERS,
    [LibraryItem.RADIO_STATION]: RADIO_LIST_FILTERS,
    [LibraryItem.SONG]: SONG_LIST_FILTERS,
};
