import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { createAuthHeader } from '/@/renderer/api/jellyfin/jellyfin-api';
import { patchCachedPlayCounts, prepareExplicitRefresh } from '/@/renderer/cache';
import { getActiveCacheDbFor } from '/@/renderer/cache/db';
import { eventEmitter } from '/@/renderer/events/event-emitter';
import { useCurrentServerWithCredential } from '/@/renderer/store/auth.store';
import { getServerUrl } from '/@/renderer/utils/normalize-server-url';
import { ContextMenu } from '/@/shared/components/context-menu/context-menu';
import { toast } from '/@/shared/components/toast/toast';
import { ServerType } from '/@/shared/types/domain-types';
import { runWithConcurrency } from '/@/shared/utils/promise-pool';

// Bound bulk-action HTTP request concurrency. Right-clicking thousands of
// songs and clicking "Mark played" otherwise sends every request in parallel
// which Jellyfin's rate-limiter rejects in batches.
const BULK_ACTION_CONCURRENCY = 8;

// Lists render from the cache without asking the server, so the new play counts
// have to be written there.
const writeCachedPlayCounts = async (serverId: string, playCounts: Map<string, number>) => {
    patchCachedPlayCounts(playCounts);
    try {
        await getActiveCacheDbFor(serverId)
            ?.songs.where('Id')
            .anyOf([...playCounts.keys()])
            .modify((row) => {
                row.Payload.playCount = playCounts.get(row.Id)!;
            });
    } catch (err) {
        console.warn('[mark-played] cache update failed', err);
    }
};

interface MarkPlayedActionProps {
    disabled?: boolean;
    ids: string[];
}

/**
 * Flip the played/unplayed state of one or more items on the Jellyfin server.
 * Useful for fixing wrong scrobble state or marking a chunk of items "played"
 * without actually playing them through.
 *
 *   Played:   POST   /Users/{userId}/PlayedItems/{itemId}
 *   Unplayed: DELETE /Users/{userId}/PlayedItems/{itemId}
 *
 * Jellyfin-only.
 */
const usePlayedToggleAction = (ids: string[]) => {
    const server = useCurrentServerWithCredential();
    const queryClient = useQueryClient();
    return useCallback(
        async (played: boolean) => {
            if (!server || server.type !== ServerType.JELLYFIN || ids.length === 0) return;
            if (!server.credential || !server.userId) return;
            const baseUrl = getServerUrl(server);
            if (!baseUrl) return;
            const serverUrl = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
            const authHeader = `${createAuthHeader()}, Token="${server.credential}"`;

            const userId = server.userId;
            const playCounts = new Map<string, number>();
            const flipOne = async (id: string): Promise<boolean> => {
                try {
                    const res = await fetch(
                        `${serverUrl}/Users/${encodeURIComponent(userId)}/PlayedItems/${encodeURIComponent(id)}`,
                        {
                            headers: { Authorization: authHeader },
                            method: played ? 'POST' : 'DELETE',
                        },
                    );
                    if (!res.ok) return false;
                    // Jellyfin answers with the item's new user data.
                    const userData = await res.json().catch(() => null);
                    if (typeof userData?.PlayCount === 'number') {
                        playCounts.set(id, userData.PlayCount);
                    }
                    return true;
                } catch (err) {
                    console.warn('[mark-played] request failed', err);
                    return false;
                }
            };

            const results = await runWithConcurrency(ids, BULK_ACTION_CONCURRENCY, (id) =>
                flipOne(id),
            );
            const ok = results.filter(Boolean).length;
            if (ok > 0) {
                await writeCachedPlayCounts(server.id, playCounts);
                // Album and playlist details keep their own copies of the songs,
                // so they have to ask the server. No entity is named: dropping
                // the song rows would reshuffle a Random list.
                prepareExplicitRefresh();
                // Infinite lists hold their rows themselves and ignore invalidation.
                eventEmitter.emit('USER_PLAY_COUNT', { playCounts, serverId: server.id });

                // The visible userPlayCount/userPlayed flags live on song / album
                // / artist / playlist rows. Invalidate those namespaces only -
                // an earlier version used `predicate: () => true` which fired a
                // refetch storm across every cached query, but narrowing too
                // aggressively (the next pass omitted playlists) left
                // playlist-detail views showing stale play counts.
                const serverId = server.id;
                queryClient.invalidateQueries({
                    predicate: (q) => {
                        const key = q.queryKey;
                        if (!Array.isArray(key) || key.length < 2) return false;
                        if (key[0] !== serverId) return false;
                        const ns = key[1];
                        return (
                            ns === 'songs' ||
                            ns === 'albums' ||
                            ns === 'albumArtists' ||
                            ns === 'playlists'
                        );
                    },
                });
            }
            return ok;
        },
        [ids, queryClient, server],
    );
};

export const MarkPlayedAction = ({ disabled, ids }: MarkPlayedActionProps) => {
    const { t } = useTranslation();
    const server = useCurrentServerWithCredential();
    const setPlayed = usePlayedToggleAction(ids);

    const handleSetPlayed = async (played: boolean) => {
        const ok = await setPlayed(played);
        if (ok === undefined) return;
        if (ok === 0) {
            toast.error({ message: t('page.contextMenu.markPlayed_error') });
            return;
        }
        toast.info({
            message: played
                ? t('page.contextMenu.markPlayed_done', { count: ok })
                : t('page.contextMenu.markUnplayed_done', { count: ok }),
        });
    };

    if (!server || server.type !== ServerType.JELLYFIN) return null;

    return (
        <ContextMenu.Submenu>
            <ContextMenu.SubmenuTarget>
                <ContextMenu.Item
                    disabled={disabled}
                    leftIcon="check"
                    onSelect={(e) => e.preventDefault()}
                    rightIcon="arrowRightS"
                >
                    {t('page.contextMenu.playedState')}
                </ContextMenu.Item>
            </ContextMenu.SubmenuTarget>
            <ContextMenu.SubmenuContent>
                <ContextMenu.Item leftIcon="check" onSelect={() => handleSetPlayed(true)}>
                    {t('page.contextMenu.markPlayed')}
                </ContextMenu.Item>
                <ContextMenu.Item leftIcon="circle" onSelect={() => handleSetPlayed(false)}>
                    {t('page.contextMenu.markUnplayed')}
                </ContextMenu.Item>
            </ContextMenu.SubmenuContent>
        </ContextMenu.Submenu>
    );
};
