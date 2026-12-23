import { queryOptions, useQuery } from '@tanstack/react-query';
import isElectron from 'is-electron';

import { api } from '/@/renderer/api';
import { queryKeys } from '/@/renderer/api/query-keys';
import { cachedSwr, readSnapshot, snapshotSwr, toLyricsRow } from '/@/renderer/cache';
import { getDefaultStructuredIndex } from '/@/renderer/features/lyrics/api/lyrics-utils';
import { queryClient, QueryHookArgs } from '/@/renderer/lib/react-query';
import { getServerById, useSettingsStore } from '/@/renderer/store';
import { hasFeature } from '/@/shared/api/utils';
import {
    FullLyricsMetadata,
    InternetProviderLyricResponse,
    InternetProviderLyricSearchResponse,
    LyricGetQuery,
    LyricSearchQuery,
    LyricsOverride,
    LyricsQuery,
    QueueSong,
    Song,
    StructuredLyric,
    SynchronizedLyrics,
} from '/@/shared/types/domain-types';
import { LyricSource } from '/@/shared/types/domain-types';
import { LyricsResponse } from '/@/shared/types/domain-types';
import { ServerFeature } from '/@/shared/types/features-types';

const lyricsIpc = isElectron() ? window.api.lyrics : null;

export type LyricsQueryResult = {
    local: FullLyricsMetadata | null | StructuredLyric[];
    overrideData: LyricsResponse | null;
    overrideSelection: LyricsOverride | null;
    remoteAuto: FullLyricsMetadata | null;
    selected: FullLyricsMetadata | null | StructuredLyric;
    selectedOffsetMs: null | number;
    selectedStructuredIndex: number;
    selectedSynced: boolean;
    suppressRemoteAuto: boolean;
};

// Match LRC lyrics format by https://github.com/ustbhuangyi/lyric-parser
// [mm:ss.SSS] text
const timeExp = /\[(\d{2,}):(\d{2})(?:\.(\d{2,3}))?]([^\n]+)(\n|$)/g;

// Match karaoke lyrics format returned by NetEase
// [SSS,???] text
const alternateTimeExp = /\[(\d*),(\d*)]([^\n]+)(\n|$)/g;

const formatLyrics = (lyrics: string) => {
    const synchronizedLines = lyrics.matchAll(timeExp);
    const formattedLyrics: SynchronizedLyrics = [];

    for (const line of synchronizedLines) {
        const [, minute, sec, ms, text] = line;
        const minutes = parseInt(minute, 10);
        const seconds = parseInt(sec, 10);
        let milis = 0;
        if (ms) {
            milis = ms.length === 3 ? parseInt(ms, 10) : parseInt(ms, 10) * 10;
        }

        const timeInMilis = (minutes * 60 + seconds) * 1000 + milis;

        formattedLyrics.push({ startMs: timeInMilis, text });
    }

    if (formattedLyrics.length > 0) return formattedLyrics;

    const alternateSynchronizedLines = lyrics.matchAll(alternateTimeExp);
    for (const line of alternateSynchronizedLines) {
        const [, timeInMilis, , text] = line;
        const cleanText = text
            .replaceAll(/\(\d+,\d+\)/g, '')
            .replaceAll(/\s,/g, ',')
            .replaceAll(/\s\./g, '.');
        formattedLyrics.push({ startMs: Number(timeInMilis), text: cleanText });
    }

    if (formattedLyrics.length > 0) return formattedLyrics;

    // If no synchronized lyrics were found, return the original lyrics
    return lyrics;
};

export const formatLyricsForDisplay = formatLyrics;

export function computeSelectedFromResult(
    result: Pick<
        LyricsQueryResult,
        'local' | 'overrideData' | 'overrideSelection' | 'remoteAuto' | 'selectedOffsetMs'
    >,
    preferLocalLyrics: boolean,
    selectedStructuredIndex: number,
): {
    selected: FullLyricsMetadata | null | StructuredLyric;
    selectedSynced: boolean;
} {
    const { local, overrideData, overrideSelection, remoteAuto, selectedOffsetMs } = result;

    // Override takes precedence over local and remote lyrics in all scenarios if available
    if (overrideSelection && overrideData) {
        const overrideLyrics: FullLyricsMetadata = {
            artist: overrideSelection.artist,
            lyrics: overrideData,
            name: overrideSelection.name,
            offsetMs: selectedOffsetMs,
            remote: overrideSelection.remote ?? true,
            source: overrideSelection.source,
        };
        return {
            selected: overrideLyrics,
            selectedSynced: Array.isArray(overrideData),
        };
    }

    // If setting is set to prefer local lyrics, return the local lyrics if available
    if (preferLocalLyrics && hasLocalLyrics(local)) {
        if (Array.isArray(local) && local.length > 0) {
            const item = local[Math.min(selectedStructuredIndex, local.length - 1)];
            return { selected: item, selectedSynced: item.synced };
        }

        if (local != null && !Array.isArray(local) && 'lyrics' in local && local.lyrics) {
            return { selected: local, selectedSynced: Array.isArray(local.lyrics) };
        }
    }

    // If remote lyrics are automatically fetched and available, return the remote auto lyrics
    if (remoteAuto) {
        return {
            selected: remoteAuto,
            selectedSynced: Array.isArray(remoteAuto.lyrics),
        };
    }

    // Otherwise, we just return the local lyrics if available, using structured lyrics if available
    if (Array.isArray(local) && local.length > 0) {
        const item = local[Math.min(selectedStructuredIndex, local.length - 1)];
        return { selected: item, selectedSynced: item.synced };
    }

    if (local != null && !Array.isArray(local) && 'lyrics' in local && local.lyrics) {
        return { selected: local, selectedSynced: Array.isArray(local.lyrics) };
    }

    // If no lyrics are available, return null
    return { selected: null, selectedSynced: false };
}

export async function fetchLocalLyrics(params: {
    serverId: string;
    signal?: AbortSignal;
    song: QueueSong;
}): Promise<FullLyricsMetadata | null | StructuredLyric[]> {
    const { serverId, signal, song } = params;

    const server = getServerById(serverId);
    if (!server) throw new Error('Server not found');

    if (hasFeature(server, ServerFeature.LYRICS_MULTIPLE_STRUCTURED)) {
        // Same rationale as the Jellyfin path below: missing-lyrics 404s are
        // expected and the user can't do anything with them. Silently fall
        // through to the empty-lyrics result.
        const subsonicLyrics = await api.controller
            .getStructuredLyrics({
                apiClientProps: { serverId, signal },
                query: { songId: song.id },
            })
            .catch(() => undefined);
        if (subsonicLyrics?.length) return subsonicLyrics;
    } else if (hasFeature(server, ServerFeature.LYRICS_SINGLE_STRUCTURED)) {
        // Songs without lyrics return 404 from Jellyfin - that's expected and
        // there's nothing actionable about it, so swallow the rejection
        // without logging. The browser still surfaces the network 404 in the
        // devtools network panel for anyone debugging on purpose.
        const jfLyrics = await api.controller
            .getLyrics({
                apiClientProps: { serverId, signal },
                query: { songId: song.id },
            })
            .catch(() => undefined);
        if (jfLyrics) {
            return {
                artist: song.artists?.[0]?.name,
                lyrics: jfLyrics,
                name: song.name,
                remote: false,
                source: server?.name ?? 'music server',
            };
        }
    } else if (song.lyrics) {
        return {
            artist: song.artists?.[0]?.name,
            lyrics: formatLyrics(song.lyrics),
            name: song.name,
            remote: false,
            source: server?.name ?? 'music server',
        };
    }
    return null;
}

export async function fetchRemoteLyricsAuto(song: QueueSong): Promise<FullLyricsMetadata | null> {
    const { fetch } = useSettingsStore.getState().lyrics;
    if (!fetch) return null;
    const remoteLyricsResult: InternetProviderLyricResponse | null =
        await lyricsIpc?.getRemoteLyricsBySong(song);

    if (remoteLyricsResult) {
        return {
            ...remoteLyricsResult,
            lyrics: formatLyrics(remoteLyricsResult.lyrics),
            remote: true,
        };
    }
    return null;
}

export async function fetchRemoteLyricsById(params: {
    remoteSongId: string;
    remoteSource: LyricSource;
    song?: QueueSong | Song;
}): Promise<LyricsResponse | null> {
    const result = await lyricsIpc?.getRemoteLyricsByRemoteId(params as LyricGetQuery);
    if (result) return formatLyrics(result);
    return null;
}

export function getDisplayOffset(
    selected: FullLyricsMetadata | null | StructuredLyric,
    storedOffsetMs: null | number,
    selectedStructuredIndex: number,
    local: FullLyricsMetadata | null | StructuredLyric[],
    defaultOffsetMs = 0,
): number {
    if (selected && 'offsetMs' in selected && selected.offsetMs != null) {
        return selected.offsetMs;
    }

    if (Array.isArray(local) && local.length > 0) {
        const item = local[Math.min(selectedStructuredIndex, local.length - 1)];
        if (item.offsetMs != null) {
            return item.offsetMs;
        }
    }

    return storedOffsetMs ?? defaultOffsetMs;
}

export function hasLocalLyrics(local: FullLyricsMetadata | null | StructuredLyric[]): boolean {
    return (
        (Array.isArray(local) && local.length > 0) ||
        (local != null && !Array.isArray(local) && 'lyrics' in local && Boolean(local.lyrics))
    );
}

const emptyResult = (): LyricsQueryResult => ({
    local: null,
    overrideData: null,
    overrideSelection: null,
    remoteAuto: null,
    selected: null,
    selectedOffsetMs: null,
    selectedStructuredIndex: 0,
    selectedSynced: false,
    suppressRemoteAuto: false,
});

export const lyricsQueries = {
    search: (args: Omit<QueryHookArgs<LyricSearchQuery>, 'serverId'>) => {
        const key = queryKeys.songs.lyricsSearch(args.query);
        type LyricsSearchResponse = Record<LyricSource, InternetProviderLyricSearchResponse[]>;
        return queryOptions({
            gcTime: 1000 * 60 * 1,
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                snapshotSwr<LyricsSearchResponse>({
                    ctx,
                    queryKey: key,
                    remote: async () =>
                        lyricsIpc
                            ? ((await lyricsIpc.searchRemoteLyrics(
                                  args.query,
                              )) as LyricsSearchResponse)
                            : ({} as LyricsSearchResponse),
                }),
            queryKey: key,
            staleTime: 1000 * 60 * 1,
            ...args.options,
        });
    },
    songLyrics: (args: QueryHookArgs<LyricsQuery>, song: QueueSong | undefined) => {
        const lyricsKey = queryKeys.songs.lyrics(args.serverId, args.query);

        // The heavy `remote` step assembles local + remote-auto + override
        // lyrics in parallel; `apply` below persists the selection to Dexie.
        const remote = async ({ signal }: { signal?: AbortSignal }): Promise<LyricsQueryResult> => {
            if (!song) return emptyResult();

            const prev = queryClient.getQueryData<LyricsQueryResult>(lyricsKey);
            const overrideSelection = prev?.overrideSelection ?? null;
            const suppressRemoteAuto = prev?.suppressRemoteAuto ?? false;
            const selectedOffsetMs = prev?.selectedOffsetMs ?? null;
            const preferLocalLyrics = useSettingsStore.getState().lyrics.preferLocalLyrics;

            // Fetch local lyrics
            const localPromise = fetchLocalLyrics({ serverId: args.serverId, signal, song });

            // Fetch remote auto lyrics
            const remoteAutoPromise =
                suppressRemoteAuto || !useSettingsStore.getState().lyrics.fetch
                    ? null
                    : fetchRemoteLyricsAuto(song);

            // Fetch override data
            const overrideDataPromise = overrideSelection
                ? fetchRemoteLyricsById({
                      remoteSongId: overrideSelection.id,
                      remoteSource: overrideSelection.source as LyricSource,
                      song,
                  })
                : null;

            let local: FullLyricsMetadata | null | StructuredLyric[];
            let remoteAuto: FullLyricsMetadata | null;
            let overrideData: LyricsResponse | null;

            // When the user prefers local lyrics, await local first and skip
            // blocking on the remote-auto fetch if local lyrics exist — the
            // remote result is fetched in the background and patched in when
            // it resolves (#2100). Otherwise fetch all flavours in parallel.
            if (preferLocalLyrics) {
                local = await localPromise;

                if (hasLocalLyrics(local)) {
                    overrideData = overrideDataPromise ? await overrideDataPromise : null;
                    remoteAuto = null;

                    if (remoteAutoPromise) {
                        void remoteAutoPromise.then((fetchedRemoteAuto) => {
                            if (signal?.aborted || !fetchedRemoteAuto) return;
                            queryClient.setQueryData<LyricsQueryResult>(lyricsKey, (prev) =>
                                prev ? { ...prev, remoteAuto: fetchedRemoteAuto } : prev,
                            );
                        });
                    }
                } else {
                    [remoteAuto, overrideData] = await Promise.all([
                        remoteAutoPromise,
                        overrideDataPromise,
                    ]);
                }
            } else {
                [local, remoteAuto, overrideData] = await Promise.all([
                    localPromise,
                    remoteAutoPromise,
                    overrideDataPromise,
                ]);
            }

            // Default to the first synced main lyric, not index 0: structured
            // lists can lead with an unsynced or translation entry. An index is
            // only carried over from a list: a cached single lyric reports 0.
            const selectedStructuredIndex = Array.isArray(prev?.local)
                ? prev.selectedStructuredIndex
                : Array.isArray(local) && local.length > 0
                  ? getDefaultStructuredIndex(local)
                  : 0;

            const partial: Pick<
                LyricsQueryResult,
                'local' | 'overrideData' | 'overrideSelection' | 'remoteAuto' | 'selectedOffsetMs'
            > = {
                local,
                overrideData,
                overrideSelection,
                remoteAuto,
                selectedOffsetMs,
            };
            const { selected, selectedSynced } = computeSelectedFromResult(
                partial,
                preferLocalLyrics,
                selectedStructuredIndex,
            );
            return {
                ...partial,
                selected,
                selectedStructuredIndex,
                selectedSynced,
                suppressRemoteAuto,
            };
        };

        return queryOptions({
            gcTime: Infinity,
            // Paint the previous result from the snapshot map synchronously
            // so revisiting a song you've already loaded shows lyrics on
            // the first frame instead of a skeleton.
            placeholderData: (() => readSnapshot<LyricsQueryResult>(lyricsKey)) as never,
            queryFn: (ctx): Promise<LyricsQueryResult> =>
                cachedSwr<LyricsQueryResult>({
                    // Persist the lyrics payload to Dexie keyed by SongId so
                    // future loads (including across app restarts and offline)
                    // can paint instantly. We persist the SELECTED flavour —
                    // local OR a successful remote/internet fetch — so lyrics
                    // sourced from the internet are also available offline next
                    // time (per the lyrics-sync design). A null selection (no
                    // lyrics found) is left unwritten so the sweep's negative
                    // marker / on-demand retry path still applies. Reuses the
                    // same row builder as the lyrics sweep for consistency.
                    apply: async (db, fresh) => {
                        const selected = fresh?.selected;
                        if (!song?.id || !selected) return;
                        // An automatic internet match must not replace a cached server
                        // lyric, or turning 'Prefer local lyrics' back on could not find it.
                        if ('remote' in selected && selected.remote && !fresh.overrideSelection) {
                            const existing = await db.lyrics.get(song.id);
                            if (existing?.Payload && !existing.Payload.remote) return;
                        }
                        await db.lyrics.put(toLyricsRow(song.id, selected, Date.now()));
                    },
                    ctx,
                    // Dexie read-through. The persisted `Payload` carries the
                    // full FullLyricsMetadata so artist/source/synced state
                    // survives an app restart, not just the lyric text.
                    // Skipped while a search override or Clear is pending:
                    // the cached row would otherwise be served (and, with
                    // sync-first, the network never consulted), dropping the
                    // user's choice.
                    fromCache: async (db) => {
                        if (!song?.id) return undefined;
                        const prev = queryClient.getQueryData<LyricsQueryResult>(lyricsKey);
                        if (prev?.overrideSelection || prev?.suppressRemoteAuto) return undefined;
                        const cached = await db.lyrics.get(song.id);
                        if (!cached?.Payload) return undefined;
                        // Internet lyrics win when local ones are not preferred. The
                        // cached server lyric shows meanwhile, and stays if the
                        // providers fail, hang or find nothing.
                        const { preferLocalLyrics } = useSettingsStore.getState().lyrics;
                        if (!preferLocalLyrics && !cached.Payload.remote) {
                            void fetchRemoteLyricsAuto(song).then((remoteAuto) => {
                                const settings = useSettingsStore.getState().lyrics;
                                if (!remoteAuto || settings.preferLocalLyrics) return;
                                queryClient.setQueryData<LyricsQueryResult>(lyricsKey, (data) =>
                                    data && !data.overrideSelection && !data.suppressRemoteAuto
                                        ? {
                                              ...data,
                                              remoteAuto,
                                              selected: remoteAuto,
                                              selectedSynced: Array.isArray(remoteAuto.lyrics),
                                          }
                                        : data,
                                );
                            });
                        }
                        return {
                            ...emptyResult(),
                            local: cached.Payload,
                            selected: cached.Payload,
                            selectedSynced: Array.isArray(cached.Payload.lyrics),
                        };
                    },
                    queryKey: lyricsKey,
                    remote: (rctx) => remote({ signal: rctx.signal }),
                }),
            queryKey: lyricsKey,
            staleTime: Infinity,
            ...args.options,
        });
    },
    songLyricsByRemoteId: (args: QueryHookArgs<Partial<LyricGetQuery>>) => {
        const key = queryKeys.songs.lyricsByRemoteId(args.query);
        return queryOptions({
            gcTime: Infinity,
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                snapshotSwr<LyricsResponse | null>({
                    ctx,
                    queryKey: key,
                    remote: async () => {
                        const q = args.query;
                        if (!q?.remoteSongId || !q?.remoteSource) return null;
                        return fetchRemoteLyricsById({
                            remoteSongId: q.remoteSongId,
                            remoteSource: q.remoteSource as LyricSource,
                            song: q.song as QueueSong | Song | undefined,
                        });
                    },
                }),
            queryKey: key,
            staleTime: Infinity,
            ...args.options,
        });
    },
};

/** Re-resolves every song's lyrics after a setting that picks their source changed. */
export const invalidateSongLyrics = () =>
    queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[1] === 'song' && query.queryKey[2] === 'lyrics',
    });

/**
 * Did the lyrics query resolve to actual lyrics for this song?
 *
 * Subscribes to the same TanStack key as the Lyrics component, so the
 * request only fires once across both consumers. Returns:
 *   - `null` while the query is still loading (caller should keep the
 *     UI in place to avoid a flash of "no lyrics" → lyrics).
 *   - `true` once we have a resolved selection (synced or unsynced).
 *   - `false` once the fetch completes with nothing to show.
 *
 * Used by the mobile fullscreen player to hide the lyrics preview card
 * entirely when there are no lyrics — keeping it would just show an
 * empty box that scrolls into view below the cover.
 */
export const useHasLyrics = (song: QueueSong | undefined): boolean | null => {
    const enabled = Boolean(song?.id && song?._serverId);
    const { data, isLoading } = useQuery(
        lyricsQueries.songLyrics(
            {
                options: { enabled },
                query: { songId: song?.id || '' },
                serverId: song?._serverId || '',
            },
            song,
        ),
    );

    if (!enabled) return false;
    if (isLoading && !data) return null;
    return Boolean(data?.selected);
};
