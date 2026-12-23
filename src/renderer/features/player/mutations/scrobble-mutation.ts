import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';

import { api } from '/@/renderer/api';
import { queryKeys } from '/@/renderer/api/query-keys';
import { enqueueMutation, useQueuedMutationNetworkMode } from '/@/renderer/cache';
import { invalidatePlayedHomeShelves } from '/@/renderer/features/home/utils/home-query-key';
import { getIsOnline } from '/@/renderer/lib/network-status';
import { MutationOptions } from '/@/renderer/lib/react-query';
import { incrementQueuePlayCount } from '/@/renderer/store/player.store';
import { ScrobbleArgs, ScrobbleResponse } from '/@/shared/types/domain-types';

// Jellyfin counts a play on the start report, so a play whose start never arrived
// has to be recorded with its submission.
let lastStart: undefined | { id: string; reported: boolean };

export const useSendScrobble = (options?: MutationOptions) => {
    const queryClient = useQueryClient();
    const networkMode = useQueuedMutationNetworkMode();

    return useMutation<ScrobbleResponse, AxiosError, ScrobbleArgs, null>({
        mutationFn: async (args) => {
            const { event, id, submission } = args.query;

            if (submission) {
                const startReported = lastStart?.id === id ? lastStart.reported : getIsOnline();

                // Route play-count submissions through the durable queue so they
                // survive offline/reconnect cycles.
                await enqueueMutation('incrementPlayCount', {
                    ...args,
                    apiClientProps: { serverId: args.apiClientProps.serverId },
                    query: {
                        ...args.query,
                        offlinePlayedAt: startReported ? undefined : new Date().toISOString(),
                    },
                });
                return null;
            }

            // Non-submission events (progress, pause, seek, start) are fire-and-forget
            // position/state updates to the server — they don't affect play counts and
            // don't need durability.
            const start = { id, reported: getIsOnline() };
            if (event === 'start') lastStart = start;

            const result = await api.controller.scrobble({
                ...args,
                apiClientProps: { serverId: args.apiClientProps.serverId },
            });
            start.reported = result !== false;
            return result;
        },
        networkMode,
        onSuccess: (_data, variables) => {
            // Manually increment the play count for the song in the queue if scrobble was submitted
            if (variables.query.submission) {
                const serverId = variables.apiClientProps.serverId;
                incrementQueuePlayCount([variables.query.id]);

                // Invalidate the album detail query for the song's album
                if (variables.query.albumId) {
                    queryClient.invalidateQueries({
                        queryKey: queryKeys.albums.detail(serverId, {
                            id: variables.query.albumId,
                        }),
                    });
                }

                invalidatePlayedHomeShelves(queryClient, serverId);

                // Invalidate album artist top songs
                queryClient.invalidateQueries({
                    queryKey: queryKeys.albumArtists.topSongs(serverId),
                });

                // Invalidate album artist favorite songs
                queryClient.invalidateQueries({
                    queryKey: queryKeys.albumArtists.favoriteSongs(serverId),
                });
            }
        },
        ...options,
    });
};
