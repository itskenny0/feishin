import { FullLyricsMetadata, LibraryItem, Song } from '/@/shared/types/domain-types';

export type AutoDJQueueAddedEventPayload = {
    songCount: number;
};

export type EventMap = {
    AUTODJ_QUEUE_ADDED: AutoDJQueueAddedEventPayload;
    ITEM_LIST_REFRESH: ItemListRefreshEventPayload;
    ITEM_LIST_UPDATE_ITEM: ItemListUpdateItemEventPayload;
    LIST_ROWS_PRUNED: ListRowsPrunedEventPayload;
    MEDIA_NEXT: MediaNextEventPayload;
    MEDIA_PREV: MediaPrevEventPayload;
    MPV_RELOAD: MpvReloadEventPayload;
    PLAYER_LYRICS_FETCHED: PlayerLyricsFetchedEventPayload;
    PLAYER_PLAY: PlayerPlayEventPayload;
    PLAYER_REPEATED: PlayerRepeatedEventPayload;
    PLAYER_SEEK_TO_TIMESTAMP: PlayerSeekToTimestampEventPayload;
    PLAYER_STOP: PlayerStopEventPayload;
    PLAYLIST_MOVE_DOWN: PlaylistMoveEventPayload;
    PLAYLIST_MOVE_TO_BOTTOM: PlaylistMoveEventPayload;
    PLAYLIST_MOVE_TO_TOP: PlaylistMoveEventPayload;
    PLAYLIST_MOVE_UP: PlaylistMoveEventPayload;
    PLAYLIST_REORDER: PlaylistReorderEventPayload;
    QUEUE_RESTORED: QueueRestoredEventPayload;
    TAG_EDITED: TagEditedEventPayload;
    USER_FAVORITE: UserFavoriteEventPayload;
    USER_PLAY_COUNT: UserPlayCountEventPayload;
    USER_RATING: UserRatingEventPayload;
};

// Broadcast key for ITEM_LIST_REFRESH: every mounted list loader treats it
// as "refresh yourself" regardless of its own eventKey. Used by the mobile
// pull-to-refresh gesture, which doesn't know which list surface the
// current route renders.
export const ITEM_LIST_REFRESH_ALL = '*';

export type ItemListRefreshEventPayload = {
    key: string;
};

export type ItemListUpdateItemEventPayload = {
    index: number;
    item: unknown;
    key: string;
};

export type ListRowsPrunedEventPayload = {
    itemTypes: LibraryItem[];
    serverId: string;
};

export type MediaNextEventPayload = {
    currentIndex: number;
    nextIndex: number;
};

export type MediaPrevEventPayload = {
    currentIndex: number;
    prevIndex: number;
};

export type MpvReloadEventPayload = Record<string, never>;

export type PlayerLyricsFetchedEventPayload = {
    lyrics: FullLyricsMetadata;
    offsetMs: null | number;
    synced: boolean;
};

export type PlayerPlayEventPayload = {
    id: string;
    index: number;
};

export type PlayerRepeatedEventPayload = {
    index: number;
};

export type PlayerSeekToTimestampEventPayload = {
    timestamp: number;
};

export type PlayerStopEventPayload = {
    id?: string;
    index?: number;
    reset: boolean;
};

export type PlaylistMoveEventPayload = {
    playlistId: string;
    sourceIds: string[];
};

export type PlaylistReorderEventPayload = {
    edge: 'bottom' | 'top' | null;
    playlistId: string;
    sourceIds: string[];
    targetId: string;
};

export type QueueRestoredEventPayload = {
    data: Song[];
    index: number;
    position: number;
};

export type TagEditedEventPayload = {
    id: string[];
    itemType: LibraryItem;
    serverId: string;
};

export type UserFavoriteEventPayload = {
    favorite: boolean;
    id: string[];
    itemType: LibraryItem;
    serverId: string;
};

export type UserPlayCountEventPayload = {
    playCounts: Map<string, number>;
    serverId: string;
};

export type UserRatingEventPayload = {
    id: string[];
    itemType: LibraryItem;
    rating: null | number;
    serverId: string;
};
