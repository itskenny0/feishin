import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';

import { api } from '/@/renderer/api';
import {
    refreshPlaylistAfterEdit,
    refreshPlaylistLists,
} from '/@/renderer/features/playlists/mutations/refresh-playlists';
import { MutationHookArgs } from '/@/renderer/lib/react-query';
import { UpdatePlaylistArgs, UpdatePlaylistResponse } from '/@/shared/types/domain-types';

export const useUpdatePlaylist = (args: MutationHookArgs) => {
    const { options } = args || {};
    const queryClient = useQueryClient();

    return useMutation<UpdatePlaylistResponse, AxiosError, UpdatePlaylistArgs, null>({
        mutationFn: (args) => {
            return api.controller.updatePlaylist({
                ...args,
                apiClientProps: { serverId: args.apiClientProps.serverId },
            });
        },
        onSuccess: async (_data, variables) => {
            const { apiClientProps, query } = variables;
            const serverId = apiClientProps.serverId;

            if (!serverId) return;

            // Smart-playlist rule changes alter the tracklist too.
            if (query?.id) await refreshPlaylistAfterEdit(queryClient, serverId, query.id);
            else refreshPlaylistLists(queryClient, serverId);
        },
        ...options,
    });
};
