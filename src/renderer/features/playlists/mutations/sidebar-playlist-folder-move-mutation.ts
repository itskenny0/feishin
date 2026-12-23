import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';

import { api } from '/@/renderer/api';
import {
    refreshPlaylistLists,
    renameCachedPlaylist,
} from '/@/renderer/features/playlists/mutations/refresh-playlists';
import { Playlist } from '/@/shared/types/domain-types';

export const sidebarPlaylistFolderMoveMutationKey = ['sidebar-playlist-folder-move'];

export type SidebarPlaylistFolderMoveArgs = {
    serverId: string;
    updates: SidebarPlaylistFolderMoveUpdate[];
};

export type SidebarPlaylistFolderMoveUpdate = {
    newName: string;
    playlist: Playlist;
};

export const useSidebarPlaylistFolderMove = () => {
    const queryClient = useQueryClient();

    return useMutation<void, AxiosError, SidebarPlaylistFolderMoveArgs>({
        mutationFn: async ({ serverId, updates }) => {
            for (const { newName, playlist } of updates) {
                if (newName === playlist.name) continue;

                await api.controller.updatePlaylist({
                    apiClientProps: { serverId },
                    body: {
                        comment: playlist.description || '',
                        name: newName,
                        ownerId: playlist.ownerId || '',
                        ...(playlist.public !== null ? { public: playlist.public } : {}),
                        queryBuilderRules: playlist.rules ?? undefined,
                        sync: playlist.sync ?? undefined,
                    },
                    query: { id: playlist.id },
                });
                await renameCachedPlaylist(playlist.id, newName);
            }
        },
        mutationKey: sidebarPlaylistFolderMoveMutationKey,
        // Also after a partial failure: the renames that landed must show.
        onSettled: (_data, _error, { serverId }) => {
            refreshPlaylistLists(queryClient, serverId);
        },
    });
};

export const useIsMutatingSidebarPlaylistFolderMove = () => {
    return useIsMutating({ mutationKey: sidebarPlaylistFolderMoveMutationKey }) > 0;
};
