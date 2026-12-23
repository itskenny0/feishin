import type { Aedes, AuthErrorCode } from 'aedes';
import type Bonjour from 'bonjour-service';

/**
 * Embedded MQTT broker for peer-sync.
 *
 * `aedes` over WebSocket so the renderer (which can only do WS in the web
 * build) and the main-process desktop side speak the same protocol. The
 * broker is **opt-in**: the renderer flips `enabled` via IPC when the user
 * toggles the corresponding settings switch. Disabled is the default and
 * Feishin behaves identically to upstream when the setting is off.
 *
 * mDNS announcement uses `bonjour-service` so other Feishins on the same
 * LAN can auto-discover the broker without configuring an URL.
 *
 * Security model:
 *
 *   - The MQTT username is the Jellyfin user id; password is the shared
 *     room key. Both must match the room key the broker was started with.
 *   - Each connected client is sandboxed to its userId namespace via
 *     authorizePublish / authorizeSubscribe. A misbehaving client cannot
 *     read or write outside its own `feishin/v1/<userId>/+/+` subtree.
 *   - TLS is optional and self-signed: the cert path comes in via IPC and
 *     is read from disk at start; the renderer is responsible for
 *     generating one on first opt-in.
 */
// MQTT CONNACK return code for "Bad username or password". Mirrors aedes'
// `AuthErrorCode.BAD_USERNAME_OR_PASSWORD` const enum, which can't be
// referenced under `isolatedModules`.
const CONNACK_BAD_CREDENTIALS = 4 as AuthErrorCode;
import { ipcMain } from 'electron';
import { readFile } from 'fs/promises';
import { createServer as createHttpServer, Server as HttpServer } from 'http';
import { createServer as createHttpsServer, Server as HttpsServer } from 'https';
import { WebSocketServer } from 'ws';
import { createWebSocketStream } from 'ws';

const TAG = '[peer-broker]';
const log = (...args: unknown[]) => console.info(TAG, ...args);
const warn = (...args: unknown[]) => console.warn(TAG, ...args);

const MDNS_SERVICE_TYPE = 'feishin-mqtt';

export interface PeerBrokerConfig {
    /** Listen host. `0.0.0.0` exposes the broker on the LAN. */
    host: string;
    /** Listen port. Must be free on the host. */
    port: number;
    /** Shared room key — clients must present this as the MQTT password. */
    roomKey: string;
    /** Optional TLS cert path; pair `tlsCertPath`+`tlsKeyPath` to enable. */
    tlsCertPath?: string;
    /** Optional TLS key path. */
    tlsKeyPath?: string;
}

interface ActiveBroker {
    aedes: Aedes;
    bonjour: InstanceType<typeof Bonjour>;
    config: PeerBrokerConfig;
    httpServer: HttpServer | HttpsServer;
    service: ReturnType<InstanceType<typeof Bonjour>['publish']>;
    wsServer: WebSocketServer;
}

let active: ActiveBroker | null = null;

/**
 * Topic-prefix gate for a client. The MQTT username (Jellyfin user id) is
 * baked into the namespace; a client connecting as user A cannot publish or
 * subscribe under user B's prefix.
 */
const allowedRoot = (username: string | undefined): null | string => {
    if (!username) return null;
    return `feishin/v1/${username}/`;
};

const isUnderRoot = (topic: string, root: string): boolean =>
    topic.startsWith(root) || topic === root.slice(0, -1);

/**
 * WeakMap from authenticated aedes Client to the Jellyfin user id presented
 * at CONNECT time. We previously stashed this as a property on the client
 * itself which forced an `as unknown as Record<string, unknown>` cast at
 * every ACL hook. The WeakMap keeps the lookup type-safe without retaining
 * disconnected clients past their natural lifetime.
 */
type AedesClient = Parameters<NonNullable<Aedes['authenticate']>>[0];
const clientUserIds = new WeakMap<AedesClient, string>();

const attachHandlers = (aedes: Aedes, roomKey: string): void => {
    aedes.authenticate = (client, username, password, callback) => {
        const usernameOk = typeof username === 'string' && username.length > 0;
        const presented = password ? password.toString() : '';
        const passwordOk = presented === roomKey;
        if (!usernameOk || !passwordOk) {
            warn('authenticate denied', { clientId: client.id });
            const err = new Error('Bad credentials') as Error & { returnCode: AuthErrorCode };
            err.returnCode = CONNACK_BAD_CREDENTIALS;
            callback(err, false);
            return;
        }
        clientUserIds.set(client, username);
        log('client authenticated', { clientId: client.id, username });
        callback(null, true);
    };

    aedes.authorizePublish = (client, packet, callback) => {
        const username = client ? clientUserIds.get(client) : undefined;
        const root = allowedRoot(username);
        if (!root || !isUnderRoot(packet.topic, root)) {
            warn('publish denied', { clientId: client?.id, topic: packet.topic });
            callback(new Error('publish out of namespace'));
            return;
        }
        callback(null);
    };

    aedes.authorizeSubscribe = (client, sub, callback) => {
        const username = client ? clientUserIds.get(client) : undefined;
        const root = allowedRoot(username);
        if (!root) {
            callback(new Error('subscribe out of namespace'), null);
            return;
        }
        // Wildcards: only accept patterns under our root. We allow exactly
        // the shape `feishin/v1/<user>/...` — the client's room is its own
        // userId subtree.
        if (!sub.topic.startsWith(root)) {
            warn('subscribe denied', { clientId: client?.id, topic: sub.topic });
            callback(new Error('subscribe out of namespace'), null);
            return;
        }
        callback(null, sub);
    };

    aedes.on('client', (client) => {
        log('client connected', { clientId: client.id });
    });
    aedes.on('clientDisconnect', (client) => {
        log('client disconnected', { clientId: client.id });
    });
    aedes.on('subscribe', (subs, client) => {
        log('subscribed', {
            clientId: client?.id,
            topics: subs.map((s) => s.topic),
        });
    });
};

/** The TLS files in effect: only a complete pair enables TLS. */
const tlsFiles = ({ tlsCertPath, tlsKeyPath }: PeerBrokerConfig) =>
    tlsCertPath && tlsKeyPath ? { cert: tlsCertPath, key: tlsKeyPath } : null;

const buildHttpServer = async (config: PeerBrokerConfig): Promise<HttpServer | HttpsServer> => {
    const tls = tlsFiles(config);
    if (tls) {
        const [cert, key] = await Promise.all([readFile(tls.cert), readFile(tls.key)]);
        return createHttpsServer({ cert, key });
    }
    return createHttpServer();
};

/**
 * Boot the embedded broker. Idempotent — if a broker is already running on
 * the same settings the call is a no-op.
 */
export const startPeerBroker = async (config: PeerBrokerConfig): Promise<void> => {
    const tls = tlsFiles(config);
    if (active) {
        const activeTls = tlsFiles(active.config);
        const same =
            active.config.host === config.host &&
            active.config.port === config.port &&
            active.config.roomKey === config.roomKey &&
            activeTls?.cert === tls?.cert &&
            activeTls?.key === tls?.key;
        if (same) return;
        await stopPeerBroker();
    }

    log('starting', { host: config.host, port: config.port, tls: Boolean(tls) });

    // Loaded on first use: the broker is opt-in and its packages block the main process.
    const [{ Aedes }, { Bonjour }] = await Promise.all([
        import('aedes'),
        import('bonjour-service'),
    ]);

    const aedes = await Aedes.createBroker();
    attachHandlers(aedes, config.roomKey);

    let httpServer: HttpServer | HttpsServer;
    try {
        httpServer = await buildHttpServer(config);
        await new Promise<void>((resolve, reject) => {
            httpServer.once('error', reject);
            httpServer.listen(config.port, config.host, () => {
                httpServer.removeListener('error', reject);
                resolve();
            });
        });
    } catch (err) {
        // aedes runs heartbeat intervals until closed; don't leak one per failed start.
        aedes.close();
        throw err;
    }

    // Attached only once listening: ws re-emits the http server's 'error', and
    // an unhandled re-emit of e.g. EADDRINUSE threw before the listen promise
    // could reject, leaving the enable IPC call pending forever.
    const wsServer = new WebSocketServer({ server: httpServer });
    wsServer.on('error', (err) => warn('server error', { err: err.message }));
    wsServer.on('connection', (ws, req) => {
        const stream = createWebSocketStream(ws);
        aedes.handle(stream as unknown as Parameters<typeof aedes.handle>[0], req as never);
    });

    const bonjour = new Bonjour();
    const service = bonjour.publish({
        name: 'Feishin Peer Sync',
        port: config.port,
        protocol: 'tcp',
        txt: {
            tls: tls ? '1' : '0',
            v: '1',
        },
        type: MDNS_SERVICE_TYPE,
    });

    active = { aedes, bonjour, config, httpServer, service, wsServer };
    log('started', { host: config.host, port: config.port });
};

/** Tear the broker down. Closes the WS, the HTTP server, and the mDNS service. */
export const stopPeerBroker = async (): Promise<void> => {
    if (!active) return;
    log('stopping');
    const { aedes, bonjour, httpServer, service, wsServer } = active;
    active = null;

    try {
        service.stop?.();
        bonjour.unpublishAll();
        bonjour.destroy();
    } catch (err) {
        warn('mdns shutdown failed', { err: (err as Error).message });
    }

    await new Promise<void>((resolve) => {
        wsServer.close(() => resolve());
        // close() waits for the clients to leave on their own, which they never do.
        for (const client of wsServer.clients) client.terminate();
    });
    await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
    });
    await new Promise<void>((resolve) => {
        aedes.close(() => resolve());
    });
    log('stopped');
};

export const isPeerBrokerRunning = (): boolean => active !== null;

// IPC contract used by the renderer Settings UI. Returns null on success
// or an error message string on failure — mirrors the existing `remote-*`
// IPC channels for symmetry.
ipcMain.handle('peer-broker-enable', async (_event, config: null | PeerBrokerConfig) => {
    try {
        if (config) {
            await startPeerBroker(config);
        } else {
            await stopPeerBroker();
        }
        return null;
    } catch (err) {
        warn('enable failed', { err: (err as Error).message });
        return (err as Error).message;
    }
});

ipcMain.handle('peer-broker-status', () => ({
    listenAddress: active ? `${active.config.host}:${active.config.port}` : undefined,
    running: active !== null,
}));
