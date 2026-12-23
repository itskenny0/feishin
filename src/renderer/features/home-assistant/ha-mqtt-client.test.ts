import { beforeEach, describe, expect, it, vi } from 'vitest';

const { client, handlers } = vi.hoisted(() => {
    const handlers: Record<string, (...a: any[]) => void> = {};
    const client = {
        connected: true,
        end: vi.fn(),
        on: vi.fn((ev: string, cb: any) => {
            handlers[ev] = cb;
            return client;
        }),
        publish: vi.fn((_t: string, _p: string, _o: any, cb?: (e?: Error) => void) => cb?.()),
        removeAllListeners: vi.fn(),
        subscribe: vi.fn((_t: string, _o: any, cb?: (e?: Error) => void) => cb?.()),
    };
    return { client, handlers };
});

vi.mock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));

// Keep the peer-client import light: only the helpers ha-mqtt-client uses.
vi.mock('/@/renderer/features/peer-sync/controller/peer-client', () => ({
    attachReconnectBackoff: () => () => {},
    buildNativeTcpStreamBuilder: vi.fn(async () => null),
    getTimerVariant: () => 'auto',
    normalizeBrokerUrl: (u: string) => u,
    RECONNECT_PERIOD_MS: 4_000,
    resolveEffectiveTransport: () => 'ws',
}));

const stopPublisher = vi.fn();
vi.mock('./ha-state', () => ({ startHaStatePublisher: vi.fn(() => stopPublisher) }));
vi.mock('./ha-art', () => ({ startHaArtPublisher: vi.fn(() => vi.fn()) }));
vi.mock('./ha-commands', () => ({ applyHaCommand: vi.fn() }));

import { startHaArtPublisher } from './ha-art';
import { applyHaCommand } from './ha-commands';
import { isHaClientConnected, startHaClient, stopHaClient } from './ha-mqtt-client';
import { startHaStatePublisher } from './ha-state';

const args = {
    brokerUrl: 'ws://broker:8083',
    deviceName: 'X',
    peerId: 'p1',
    roomKey: 'k',
    userId: 'u1',
};

describe('ha-mqtt-client', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        client.connected = true;
        stopHaClient();
        vi.clearAllMocks();
    });

    it('on connect publishes availability + discovery and subscribes', () => {
        startHaClient(args);
        handlers.connect?.();
        const topics = client.publish.mock.calls.map((c) => c[0]);
        expect(topics).toContain('feishin/ha/feishin_p1/availability');
        expect(topics.some((t: string) => t.startsWith('homeassistant/sensor/feishin_p1/'))).toBe(
            true,
        );
        expect(client.subscribe).toHaveBeenCalledWith(
            'feishin/ha/feishin_p1/cmd/+',
            expect.anything(),
            expect.anything(),
        );
        expect(isHaClientConnected()).toBe(true);
    });

    it('does not queue state/art publishes while the broker is unreachable', () => {
        startHaClient(args);
        handlers.connect?.();
        const publishState = vi.mocked(startHaStatePublisher).mock.calls[0][0];
        const publishArt = vi.mocked(startHaArtPublisher).mock.calls[0][0];
        client.publish.mockClear();

        // mqtt.js stores every QoS-1 publish made while offline and replays
        // them all on reconnect; the connect handler republishes fresh state.
        client.connected = false;
        publishState('{"state":"playing"}');
        publishArt('AAAA');
        expect(client.publish).not.toHaveBeenCalled();

        client.connected = true;
        publishState('{"state":"playing"}');
        expect(client.publish).toHaveBeenCalledTimes(1);
    });

    it('routes inbound cmd topics to applyHaCommand', () => {
        startHaClient(args);
        handlers.connect?.();
        handlers.message?.('feishin/ha/feishin_p1/cmd/next', Buffer.from('PRESS'));
        expect(applyHaCommand).toHaveBeenCalledWith('next', 'PRESS');
    });

    it('a restart keeps the device in Home Assistant unless its broker changed', () => {
        const cleared = () =>
            client.publish.mock.calls.filter(
                (c) => String(c[0]).startsWith('homeassistant/') && c[1] === '',
            ).length;
        startHaClient(args);
        handlers.connect?.();
        startHaClient({ ...args, deviceName: 'Kitchen' });
        expect(client.end).toHaveBeenCalledTimes(1);
        expect(cleared()).toBe(0);

        startHaClient({ ...args, brokerUrl: 'ws://other:8083' });
        expect(cleared()).toBeGreaterThan(0);
    });

    it('stop clears discovery, goes offline, and ends the client', () => {
        startHaClient(args);
        handlers.connect?.();
        client.publish.mockClear();
        stopHaClient();
        const cleared = client.publish.mock.calls.filter(
            (c) => String(c[0]).startsWith('homeassistant/') && c[1] === '',
        );
        expect(cleared.length).toBeGreaterThan(0);
        const offline = client.publish.mock.calls.find(
            (c) => c[0] === 'feishin/ha/feishin_p1/availability' && c[1] === 'offline',
        );
        expect(offline).toBeTruthy();
        expect(client.end).toHaveBeenCalled();
        expect(stopPublisher).toHaveBeenCalled();
    });
});
