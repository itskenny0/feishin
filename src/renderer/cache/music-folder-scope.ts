import type { QueryKey } from '@tanstack/react-query';

import { getIsOnline } from '/@/renderer/lib/network-status';
import { useAuthStore } from '/@/renderer/store/auth.store';

/**
 * True while the user has limited the library to some of the server's music
 * folders. Cached rows do not record their folder, so list reads must then go
 * to the server, where the API layer applies the selection. Offline the whole
 * cached library is still better than an empty list.
 */
export const isMusicFolderScopeActive = (): boolean =>
    Boolean(useAuthStore.getState().currentServer?.musicFolderId?.length) && getIsOnline();

const SCOPED_ENTITIES = new Set(['albumArtists', 'albums', 'artists', 'genres', 'songs']);

/** Whether `[serverId, entity, kind, ...]` is a list or count the scope applies to. */
export const isMusicFolderScopedKey = (key: QueryKey): boolean =>
    SCOPED_ENTITIES.has(key[1] as string) &&
    (key[2] === 'list' || key[2] === 'count') &&
    isMusicFolderScopeActive();
