import type {
    RemoteDevice,
    RemotePlayCommand,
    RemotePlaystateCommand,
} from '/@/renderer/features/jellyfin-remote-target/types';
import type { ServerListItemWithCredential, Song } from '/@/shared/types/domain-types';

import chunk from 'lodash/chunk';

import { jfApiClient } from '/@/renderer/api/jellyfin/jellyfin-api';
import { JF_FIELDS } from '/@/renderer/api/jellyfin/jellyfin-controller';
import { jfNormalize } from '/@/shared/api/jellyfin/jellyfin-normalize';

/**
 * The custom api implementation in jfApiClient swallows non-2xx responses
 * and returns them as a normal result (so callers can inspect the status).
 * For control commands we want errors to surface, so wrap the status check
 * here and throw a RemoteCommandError on failure.
 */
class RemoteCommandError extends Error {
    constructor(
        public readonly endpoint: string,
        public readonly status: number,
        body: unknown,
    ) {
        const detail =
            typeof body === 'string'
                ? body
                : body && typeof body === 'object' && 'Message' in body
                  ? String((body as { Message: unknown }).Message)
                  : '';
        super(`Remote command failed (${endpoint}): HTTP ${status}${detail ? ` — ${detail}` : ''}`);
        this.name = 'RemoteCommandError';
    }
}

const assertOk = (endpoint: string, res: { body: unknown; status: number | undefined }): void => {
    if (typeof res.status !== 'number' || res.status < 200 || res.status >= 300) {
        throw new RemoteCommandError(endpoint, res.status ?? 0, res.body);
    }
};

interface RawSession {
    Capabilities?: { SupportsMediaControl?: boolean };
    Client?: unknown;
    DeviceId?: unknown;
    DeviceName?: unknown;
    Id?: unknown;
    LastActivityDate?: unknown;
    NowPlayingItem?: null | {
        AlbumArtist?: null | string;
        Artists?: string[];
        Id?: string;
        Name?: string;
    };
    PlayState?: { IsPaused?: boolean };
    SupportedCommands?: unknown;
    SupportsMediaControl?: boolean;
    SupportsRemoteControl?: boolean;
}

type ServerArg = { server: ServerListItemWithCredential };

/**
 * Ids travel in the query string at about 35 characters each and servers reject
 * a request line over 8 KB with HTTP 414, so longer lists go out in batches.
 */
const MAX_IDS_PER_REQUEST = 200;
/** Fewest tracks kept ahead of a start track that lies beyond the first batch. */
const TRACKS_KEPT_BEFORE_START = 50;
/**
 * Gives the target time to load the PlayNow batch before the rest is appended.
 * Clients handle Play messages concurrently, and a PlayLast that arrives while
 * nothing is playing yet would start its own queue.
 */
const APPEND_DELAY_MS = 1_500;

/** Bumped by every PlayNow so a superseded one stops appending its remainder. */
let playNowGeneration = 0;

/** For a stop, or a play over MQTT, which also ends the queue being appended to. */
export const cancelPendingAppend = (): void => {
    playNowGeneration += 1;
};

/**
 * Convert a raw `/Sessions` payload row to a `RemoteDevice`. Narrow and
 * defensive — any malformed row is dropped rather than allowed to poison the
 * device list. Shared by the poller path (this module) and the WS push path
 * (sessions-sink) so both produce structurally identical devices.
 */
export const safeSessionToDevice = (raw: unknown): null | RemoteDevice => {
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as RawSession;
    if (typeof s.Id !== 'string' || typeof s.DeviceId !== 'string') return null;
    const np = s.NowPlayingItem ?? null;
    return {
        capabilities: Array.isArray(s.SupportedCommands) ? (s.SupportedCommands as string[]) : [],
        client: typeof s.Client === 'string' ? s.Client : '',
        deviceId: s.DeviceId,
        deviceName: typeof s.DeviceName === 'string' ? s.DeviceName : 'Unknown device',
        isPaused: Boolean(s.PlayState?.IsPaused),
        lastActivityIso: typeof s.LastActivityDate === 'string' ? s.LastActivityDate : '',
        nowPlayingArtist: np?.Artists?.[0] ?? np?.AlbumArtist ?? null,
        nowPlayingItemId: np?.Id ?? null,
        nowPlayingTitle: np?.Name ?? null,
        sessionId: s.Id,
        // Read both — Jellyfin clients are inconsistent: jellyfin-web sets
        // SupportsRemoteControl but not SupportsMediaControl; JMP/Findroid
        // typically set SupportsMediaControl. Either signal means the
        // session accepts inbound playback commands.
        supportsMediaControl: Boolean(
            s.SupportsMediaControl ?? s.Capabilities?.SupportsMediaControl,
        ),
        supportsRemoteControl: Boolean(s.SupportsRemoteControl),
    };
};

export const remoteTargetApi = {
    /**
     * Hydrate a list of item IDs into Song objects via the existing /Items
     * route, in request order. Unknown ids are left out. Rejects when a request
     * fails, so callers can tell an error from an empty result.
     */
    hydrateSongs: async (args: ServerArg & { itemIds: string[] }): Promise<Song[]> => {
        if (args.itemIds.length === 0) return [];
        const server = args.server;
        if (!server.userId) return [];
        const byId = new Map<string, Song>();
        for (const ids of chunk(args.itemIds, MAX_IDS_PER_REQUEST)) {
            const res = await jfApiClient({ server }).getSongList({
                params: { userId: server.userId },
                query: {
                    Fields: JF_FIELDS.SONG,
                    Ids: ids.join(','),
                    IncludeItemTypes: 'Audio',
                    Limit: ids.length,
                    Recursive: true,
                },
            });
            if (res.status !== 200) {
                throw new RemoteCommandError('GET /Items', res.status ?? 0, res.body);
            }
            for (const item of res.body.Items) byId.set(item.Id, jfNormalize.song(item, server));
        }
        return args.itemIds.map((id) => byId.get(id)).filter((s): s is Song => Boolean(s));
    },

    /**
     * Fetch every session the current user can control (ControllableByUserId
     * filters to ones the user has permission to drive), plus each matching
     * raw session object so callers can read fields not in RemoteDevice (e.g.
     * NowPlayingQueue).
     *
     * Throws on non-2xx so the poller can show an error banner instead of
     * silently looking like there are simply no devices.
     */
    listSessionsWithRaw: async (
        args: ServerArg,
    ): Promise<{ devices: RemoteDevice[]; raws: Record<string, unknown> }> => {
        const userId = args.server.userId;
        if (!userId) return { devices: [], raws: {} };
        const res = await jfApiClient({ server: args.server }).getSessions({
            query: { ControllableByUserId: userId },
        });
        assertOk('GET /Sessions', res);
        if (!Array.isArray(res.body)) return { devices: [], raws: {} };
        const raws: Record<string, unknown> = {};
        const devices: RemoteDevice[] = [];
        for (const s of res.body) {
            const device = safeSessionToDevice(s);
            if (!device) continue;
            devices.push(device);
            raws[device.sessionId] = s;
        }
        return { devices, raws };
    },

    /**
     * Push a list of itemIds to a session with PlayNow/PlayNext/PlayLast.
     *
     * A long PlayNow resolves once the target has accepted the batch holding
     * the start track; the rest is appended in the background. Jellyfin cannot
     * prepend, so tracks far ahead of a late start track are dropped.
     */
    play: async (
        args: ServerArg & {
            itemIds: string[];
            playCommand: RemotePlayCommand;
            sessionId: string;
            startIndex?: number;
            startPositionTicks?: number;
        },
    ): Promise<void> => {
        const { itemIds, playCommand, server, sessionId, startIndex, startPositionTicks } = args;
        const send = async (
            ids: string[],
            command: RemotePlayCommand,
            start?: { index?: number; positionTicks?: number },
        ) => {
            const res = await jfApiClient({ server }).postPlaying({
                body: null,
                params: { sessionId },
                query: {
                    ItemIds: ids.join(','),
                    PlayCommand: command,
                    StartIndex: start?.index,
                    StartPositionTicks: start?.positionTicks,
                },
            });
            assertOk('Play', res);
        };

        const generation = playCommand === 'PlayNow' ? ++playNowGeneration : playNowGeneration;
        if (itemIds.length <= MAX_IDS_PER_REQUEST) {
            await send(itemIds, playCommand, {
                index: startIndex,
                positionTicks: startPositionTicks,
            });
            return;
        }

        if (playCommand !== 'PlayNow') {
            const batches = chunk(itemIds, MAX_IDS_PER_REQUEST);
            // Each PlayNext batch lands directly after the current track.
            if (playCommand === 'PlayNext') batches.reverse();
            for (const ids of batches) await send(ids, playCommand);
            return;
        }

        const start = startIndex ?? 0;
        // Near the end of the queue the first batch reaches further back to be full.
        const from =
            start < MAX_IDS_PER_REQUEST
                ? 0
                : Math.min(start - TRACKS_KEPT_BEFORE_START, itemIds.length - MAX_IDS_PER_REQUEST);
        const [first, ...rest] = chunk(itemIds.slice(from), MAX_IDS_PER_REQUEST);
        await send(first, 'PlayNow', { index: start - from, positionTicks: startPositionTicks });

        void (async () => {
            await new Promise((resolve) => setTimeout(resolve, APPEND_DELAY_MS));
            for (const ids of rest) {
                if (generation !== playNowGeneration) return;
                await send(ids, 'PlayLast');
            }
        })().catch((err) => {
            // Playback already started; rejecting here would restart it.
            console.warn('[remote-target] appending the rest of the queue failed', err);
        });
    },

    /**
     * Send a GeneralCommand (SetVolume, Mute, …).
     */
    sendGeneralCommand: async (
        args: ServerArg & {
            arguments?: Record<string, string>;
            name: string;
            sessionId: string;
        },
    ): Promise<void> => {
        const res = await jfApiClient({ server: args.server }).postGeneralCommand({
            body: { Arguments: args.arguments, Name: args.name },
            params: { sessionId: args.sessionId },
        });
        assertOk(`GeneralCommand:${args.name}`, res);
    },

    /**
     * Send a transport command to a session.
     */
    sendPlaystate: async (
        args: ServerArg & {
            command: RemotePlaystateCommand;
            seekPositionTicks?: number;
            sessionId: string;
        },
    ): Promise<void> => {
        const res = await jfApiClient({ server: args.server }).postPlayingCommand({
            body: null,
            params: { command: args.command, sessionId: args.sessionId },
            query: { SeekPositionTicks: args.seekPositionTicks },
        });
        assertOk(`Playstate:${args.command}`, res);
    },
};

export { RemoteCommandError };
