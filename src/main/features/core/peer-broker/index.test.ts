// @vitest-environment node
import type { AddressInfo } from 'net';

import { Aedes } from 'aedes';
import { createServer } from 'http';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

vi.mock('electron', () => ({ ipcMain: { handle: () => {} } }));
// No mDNS announcements from a test run.
vi.mock('bonjour-service', () => ({
    Bonjour: class {
        destroy = vi.fn();
        publish = vi.fn(() => ({}));
        unpublishAll = vi.fn();
    },
}));

import { isPeerBrokerRunning, startPeerBroker, stopPeerBroker } from './index';

describe('startPeerBroker', () => {
    it('closes the broker it created when the port is already in use', async () => {
        const blocker = createServer();
        await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
        const { port } = blocker.address() as AddressInfo;

        const createBroker = vi.spyOn(Aedes, 'createBroker');
        try {
            await expect(
                startPeerBroker({ host: '127.0.0.1', port, roomKey: 'room' }),
            ).rejects.toMatchObject({ code: 'EADDRINUSE' });

            // aedes keeps heartbeat intervals alive until close(); a leaked
            // instance per failed enable would never be reclaimed.
            const aedes = await createBroker.mock.results[0].value;
            expect(aedes.closed).toBe(true);
            expect(isPeerBrokerRunning()).toBe(false);
        } finally {
            createBroker.mockRestore();
            await new Promise((resolve) => blocker.close(resolve));
        }
    });

    it('restarts a running broker when only the TLS paths change', async () => {
        const probe = createServer();
        await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
        const { port } = probe.address() as AddressInfo;
        await new Promise((resolve) => probe.close(resolve));
        const config = { host: '127.0.0.1', port, roomKey: 'room' };

        await startPeerBroker(config);
        // Unreadable paths: rejecting proves the TLS config was applied at all.
        await expect(
            startPeerBroker({ ...config, tlsCertPath: '/nope.pem', tlsKeyPath: '/nope.key' }),
        ).rejects.toMatchObject({ code: 'ENOENT' });
        expect(isPeerBrokerRunning()).toBe(false);
    });
});

const connect = async (port: number) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    client.on('error', () => {});
    await new Promise((resolve) => client.once('open', resolve));
    return client;
};

const freePort = async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    return port;
};

describe('stopPeerBroker', () => {
    it('restarts and stops while a client is connected', async () => {
        const port = await freePort();
        const config = { host: '127.0.0.1', port, roomKey: 'room' };
        await startPeerBroker(config);
        const first = await connect(port);
        const firstClosed = new Promise((resolve) => first.once('close', resolve));

        await startPeerBroker({ ...config, roomKey: 'other' });
        await firstClosed;

        await connect(port);
        await stopPeerBroker();
        expect(isPeerBrokerRunning()).toBe(false);
    });

    it('restarts for a complete TLS pair but not for half of one', async () => {
        const config = { host: '127.0.0.1', port: await freePort(), roomKey: 'room' };
        await startPeerBroker(config);
        try {
            const client = await connect(config.port);
            await startPeerBroker({ ...config, tlsCertPath: '/missing/cert.pem' });
            expect(client.readyState).toBe(WebSocket.OPEN);

            await expect(
                startPeerBroker({
                    ...config,
                    tlsCertPath: '/missing/cert.pem',
                    tlsKeyPath: '/missing/key.pem',
                }),
            ).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            await stopPeerBroker();
        }
    });
});
