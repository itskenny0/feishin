import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';

import { api } from '/@/renderer/api';
import { refreshPlaylistAfterEdit } from '/@/renderer/features/playlists/mutations/refresh-playlists';
import { MutationHookArgs } from '/@/renderer/lib/react-query';
import { SetPlaylistSongsArgs } from '/@/shared/types/domain-types';

export const useUpdatePlaylistTracks = (args: MutationHookArgs) => {
    const { options } = args || {};
    const queryClient = useQueryClient();

    return useMutation<null, AxiosError, SetPlaylistSongsArgs, null>({
        mutationFn: (args) =>
            api.controller.setPlaylistSongs({
                ...args,
                apiClientProps: { serverId: args.apiClientProps.serverId },
            }),
        onSuccess: async (_data, variables) => {
            const { apiClientProps, body } = variables;
            const serverId = apiClientProps.serverId;

            if (!serverId) return;

            if (body?.id) await refreshPlaylistAfterEdit(queryClient, serverId, body.id);
        },
        ...options,
    });
};
