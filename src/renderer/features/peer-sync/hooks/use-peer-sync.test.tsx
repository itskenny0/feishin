/**
 * use-peer-sync: the renderer lifecycle hook that boots the MQTT client.
 *
 * Pins the room-key contract: the broker auth password handed to
 * `startPeerClient` is the Jellyfin username (deterministic, shared across the
 * same account's devices), NOT the (now-vestigial) persisted random roomKey.
 * Also pins that the client does not boot without a signed-in username.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// is-electron → false so the embedded-broker status poller stays inert;
// flipped per test (after module-level isElectron() consts are evaluated) to
// exercise the embedded-broker boot path.
const electron = vi.hoisted(() => ({ value: false }));
vi.mock('is-electron', () => ({ default: () => electron.value }));

// Capture startPeerClient args. The other lifecycle deps run for real but are
// inert in jsdom (no real broker, timers cleaned up on unmount).
const startPeerClient = vi.fn();
const stopPeerClient = vi.fn();
const publishPresenceHeartbeat = vi.fn();
vi.mock('/@/renderer/features/peer-sync/controller/peer-client', () => ({
    isPeerClientConnected: () => false,
    // The hook warms the lazy MQTT publish seam on boot
    // (peer-dispatcher.warmMqttPublish → dynamic import of this module), so the
    // mock must expose publishCommand or the warm rejects.
    publishCommand: () => {},
    publishPing: () => null,
    publishPresenceHeartbeat: () => publishPresenceHeartbeat(),
    startPeerClient: (...args: unknown[]) => startPeerClient(...args),
    stopPeerClient: () => stopPeerClient(),
}));

import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import {
    MQTT_PRESENCE_TTL_MS,
    pickTransport,
    recordPresence,
    __resetForTests as resetTransportSelector,
    setSyncEnabled,
} from '/@/renderer/features/peer-sync/controller/transport-selector';
import { PeerSyncHook } from '/@/renderer/features/peer-sync/hooks/use-peer-sync';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { useSettingsStore } from '/@/renderer/store/settings.store';

type PeerEventsArg = {
    onPong?: (from: { peerId: string; userId: string }, pong: unknown) => void;
    onState?: (from: { peerId: string; userId: string }, state: unknown) => void;
};

const seedServer = (username: string | undefined) => {
    useAuthStore.setState({
        ...useAuthStore.getState(),
        currentServer: username
            ? ({
                  id: 'srv-1',
                  type: 'jellyfin',
                  userId: 'user-1',
                  username,
              } as never)
            : null,
    });
};

const seedPeerSync = (over: Record<string, unknown> = {}) => {
    const prev = useSettingsStore.getState();
    useSettingsStore.setState({
        ...prev,
        peerSync: {
            broker: { enabled: false, host: '0.0.0.0', port: 8083 },
            brokerPassword: '',
            brokerUrl: 'ws://broker.lan:8083',
            brokerUsername: '',
            enabled: true,
            homeAssistant: { deviceName: '', enabled: false },
            jellyfinRemoteEnabled: true,
            onboarded: true,
            peerId: 'peer-xyz',
            roomKey: 'stale-random-key',
            roomKeyOverride: '',
            transport: 'auto',
            ui: {
                connectButton: true,
                hideNonMqttDevices: false,
                pickerBadges: true,
                statusPill: true,
            },
            ...over,
        },
    });
};

beforeEach(() => {
    startPeerClient.mockClear();
    stopPeerClient.mockClear();
});
afterEach(() => cleanup());

describe('usePeerSync roomKey contract', () => {
    it('boots the client with roomKey = Jellyfin username, ignoring the stored roomKey', () => {
        seedServer('carol');
        seedPeerSync();
        render(<PeerSyncHook />);
        expect(startPeerClient).toHaveBeenCalledTimes(1);
        const args = startPeerClient.mock.calls[0][0] as { peerId: string; roomKey: string };
        expect(args.roomKey).toBe('carol');
        // It must NOT use the stale persisted random key.
        expect(args.roomKey).not.toBe('stale-random-key');
        expect(args.peerId).toBe('peer-xyz');
    });

    it('a roomKeyOverride REPLACES both the namespace (userId) and the auth (roomKey)', () => {
        seedServer('carol');
        seedPeerSync({ roomKeyOverride: 'family-room' });
        render(<PeerSyncHook />);
        expect(startPeerClient).toHaveBeenCalledTimes(1);
        const args = startPeerClient.mock.calls[0][0] as { roomKey: string; userId: string };
        // Both the topic namespace and the broker auth use the override, so
        // devices set to the same key share a room across different accounts.
        expect(args.roomKey).toBe('family-room');
        expect(args.userId).toBe('family-room');
    });

    it('ignores a blank/whitespace roomKeyOverride (falls back to the account)', () => {
        seedServer('carol');
        seedPeerSync({ roomKeyOverride: '   ' });
        render(<PeerSyncHook />);
        const args = startPeerClient.mock.calls[0][0] as { roomKey: string; userId: string };
        expect(args.roomKey).toBe('carol');
        expect(args.userId).toBe('user-1');
    });

    it('does not boot the client when no username is present', () => {
        seedServer(undefined);
        seedPeerSync();
        render(<PeerSyncHook />);
        expect(startPeerClient).not.toHaveBeenCalled();
    });
});

describe('usePeerSync pong → presence freshness (SEV-1)', () => {
    beforeEach(() => resetTransportSelector());
    afterEach(() => resetTransportSelector());

    it('an inbound pong refreshes the sender presence so the MQTT lane survives the TTL', () => {
        setSyncEnabled(true);
        const now = 2_000_000;
        // Selector knows the peer (seen a presence frame at t0).
        recordPresence('peer-remote', true, now);
        expect(pickTransport('peer-remote', now)).toBe('mqtt');

        seedServer('carol');
        seedPeerSync();
        render(<PeerSyncHook />);
        const events = startPeerClient.mock.calls[0][1] as PeerEventsArg;

        // A pong lands at TTL/2 — the hook's onPong must touchPresence so the
        // lane stays 'mqtt' past the original TTL boundary.
        const realNow = Date.now;
        try {
            (Date as unknown as { now: () => number }).now = () => now + MQTT_PRESENCE_TTL_MS / 2;
            events.onPong?.({ peerId: 'peer-remote', userId: 'user-1' }, {});
        } finally {
            (Date as unknown as { now: () => number }).now = realNow;
        }
        expect(pickTransport('peer-remote', now + MQTT_PRESENCE_TTL_MS + 1)).toBe('mqtt');
    });
});

describe('usePeerSync target mirror', () => {
    beforeEach(() => resetTransportSelector());
    afterEach(() => {
        useRemoteTargetStore.getState().actions.clearTarget();
        resetTransportSelector();
    });

    const pick = (deviceId: string) =>
        useRemoteTargetStore.getState().actions.setTarget({
            capabilities: [],
            deviceId,
            deviceName: 'B',
            sessionId: 's',
        });
    const nowPlayingId = () => useRemoteTargetStore.getState().mirrored.nowPlayingItem?.id;

    it('shows a paused peer whose only state frame came before it was picked', () => {
        seedServer('carol');
        seedPeerSync();
        render(<PeerSyncHook />);
        const events = startPeerClient.mock.calls[0][1] as PeerEventsArg;
        // Retained frames arrive once, on subscribe: state before presence here.
        events.onState?.(
            { peerId: 'peer-b', userId: 'user-1' },
            {
                dur: 200_000,
                paused: true,
                pos: 5_000,
                rep: 'off',
                shuf: false,
                t: 'state',
                track: { id: 'song-1', title: 'One' },
                ts: 1,
                v: 1,
                vol: 40,
            },
        );
        pick('dev-b');
        expect(nowPlayingId()).toBeUndefined();
        recordPresence('peer-b', true, Date.now(), 'dev-b');
        expect(nowPlayingId()).toBe('song-1');
        expect(useRemoteTargetStore.getState().mirrored.playState.volume).toBe(40);

        // Picking it again later replays the same frame.
        useRemoteTargetStore.getState().actions.clearTarget();
        pick('dev-b');
        expect(nowPlayingId()).toBe('song-1');
    });

    it('leaves the MQTT lane at once when the feature is turned off', () => {
        seedServer('carol');
        seedPeerSync();
        const { unmount } = render(<PeerSyncHook />);
        recordPresence('peer-b', true, Date.now(), 'dev-b');
        expect(pickTransport('peer-b')).toBe('mqtt');
        unmount();
        expect(pickTransport('peer-b')).toBe('jellyfin');
    });
});

describe('usePeerSync embedded broker boot', () => {
    const setEnabled = vi.fn(async () => null);
    beforeEach(() => {
        setEnabled.mockClear();
        electron.value = true;
        (window as unknown as { api: unknown }).api = {
            peerBroker: { setEnabled, status: async () => ({ running: false }) },
        };
    });
    afterEach(() => {
        electron.value = false;
        delete (window as unknown as { api?: unknown }).api;
    });

    it('restarts a broker enabled in a previous session, keyed on the room key', () => {
        // Main keeps no broker state across launches; only the renderer knows
        // the room key (derived from the signed-in username).
        seedServer('carol');
        seedPeerSync({
            broker: { enabled: true, host: '0.0.0.0', port: 8083 },
            brokerUrl: '',
        });
        render(<PeerSyncHook />);
        expect(setEnabled).toHaveBeenCalledWith({
            host: '0.0.0.0',
            port: 8083,
            roomKey: 'carol',
            tlsCertPath: undefined,
            tlsKeyPath: undefined,
        });
    });

    it('does not start the broker when it is off or no room key is known', () => {
        seedServer('carol');
        seedPeerSync();
        render(<PeerSyncHook />);
        cleanup();
        seedServer(undefined);
        seedPeerSync({ broker: { enabled: true, host: '0.0.0.0', port: 8083 } });
        render(<PeerSyncHook />);
        expect(setEnabled).not.toHaveBeenCalled();
    });
});
