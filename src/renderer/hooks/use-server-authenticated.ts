import isElectron from 'is-electron';
import isEqual from 'lodash/isEqual';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import i18n from '/@/i18n/i18n';
import { api } from '/@/renderer/api';
import { controller } from '/@/renderer/api/controller';
import { awaitActiveCacheDb } from '/@/renderer/cache';
import { AppRoute } from '/@/renderer/router/routes';
import {
    getServerById,
    useAuthStore,
    useAuthStoreActions,
    useCurrentServerId,
    useSettingsStore,
} from '/@/renderer/store';
import { logger } from '/@/renderer/utils/logger';
import { toast } from '/@/shared/components/toast/toast';
import { ServerType } from '/@/shared/types/domain-types';
import { AuthState } from '/@/shared/types/types';

const localSettings = isElectron() ? window.api.localSettings : null;

const MAX_NETWORK_RETRIES = 1;
const NETWORK_RETRY_DELAY_MS = 500;
const NETWORK_ERROR_CODES = ['ECONNABORTED', 'ERR_NETWORK', 'ETIMEDOUT'];
// 40 is Subsonic's "wrong username or password", which its client puts in the status
const AUTH_ERROR_STATUSES = [40, 401, 403];

type AuthenticatedServer = NonNullable<ReturnType<typeof getServerById>>;

interface AuthenticateOptions {
    /** The UI already runs from the local cache: only sign out when the credentials are rejected. */
    background: boolean;
    /** False once the user has switched server or signed out, so a late answer must be dropped. */
    isCurrent: () => boolean;
    retryAttempt?: number;
}

const getErrorStatus = (error: unknown): number | undefined => {
    const { response, status } = (error ?? {}) as {
        response?: { status?: number };
        status?: number;
    };
    return response?.status ?? status;
};

// The server could not answer: transport failure, timeout, or a proxy/server 5xx.
const isUnreachableError = (error: unknown): boolean => {
    const code = (error as undefined | { code?: string })?.code;
    if (code && NETWORK_ERROR_CODES.includes(code)) return true;

    const status = getErrorStatus(error);
    if (status !== undefined) return status >= 500;
    if (!navigator.onLine) return true;

    const message = error instanceof Error ? error.message.toLowerCase() : '';
    return message.includes('network') || message.includes('timeout');
};

const isRejectedCredentialsError = (error: unknown): boolean => {
    const status = getErrorStatus(error);
    if (status !== undefined && AUTH_ERROR_STATUSES.includes(status)) return true;

    const message = error instanceof Error ? error.message.toLowerCase() : '';
    return message.includes('forbidden') || message.includes('unauthorized');
};

// A fully synced library is served from the local cache, so the first screen
// does not have to wait for the server.
export const canStartFromCache = (server: ReturnType<typeof getServerById>) => {
    if (server?.type !== ServerType.JELLYFIN || !server.credential || !server.userId) return false;

    const { localCache } = useSettingsStore.getState();
    return localCache?.enabled === true && Boolean(localCache.firstSyncComplete?.[server.id]);
};

const refreshServerInfo = async (server: AuthenticatedServer) => {
    try {
        const serverInfo = await controller.getServerInfo({
            apiClientProps: { serverId: server.id },
        });

        if (serverInfo?.id !== server.id) return;

        const { features, version } = serverInfo;
        const stored = getServerById(server.id);

        if (stored && (version !== stored.version || !isEqual(features, stored.features))) {
            useAuthStore.getState().actions.updateServer(server.id, { features, version });
        }
    } catch (error) {
        // Log but don't fail authentication if server info fetch fails
        logger.warn('Server info fetch failed after auth', {
            action: 'server_info_fetch_failed',
            error: (error as Error).message,
            serverId: server.id,
            serverName: server.name,
        });
    }
};

const hasCachedLibrary = async (): Promise<boolean> => {
    if (useSettingsStore.getState().localCache?.enabled !== true) return false;

    try {
        const db = await awaitActiveCacheDb();
        return db ? (await db.albums.count()) > 0 : false;
    } catch {
        return false;
    }
};

// Only the first authentication after launch may start from the cache. A later
// sign-in or server switch keeps the loading state, which remounts the layout.
let hasLaunched = false;

export const useServerAuthenticated = () => {
    const serverId = useCurrentServerId();
    const [ready, setReady] = useState(() =>
        !hasLaunched && canStartFromCache(getServerById(serverId))
            ? AuthState.VALID
            : AuthState.LOADING,
    );
    const startedFromCacheRef = useRef(ready === AuthState.VALID);
    const navigate = useNavigate();
    const navigateRef = useRef(navigate);

    const { setCurrentServer, updateServer } = useAuthStoreActions();

    useEffect(() => {
        navigateRef.current = navigate;
    }, [navigate]);

    const authenticateServer = useCallback(
        async (server: AuthenticatedServer, options: AuthenticateOptions): Promise<void> => {
            const { background, isCurrent, retryAttempt = 0 } = options;
            const logContext = {
                background,
                serverId: server.id,
                serverName: server.name,
                serverType: server.type,
            };
            let credentialsRejected = false;
            let passwordUnreadable = false;

            const complete = async () => {
                // Version and features are persisted, so only the very first
                // sign-in has to wait for them.
                const serverInfo = refreshServerInfo(server);
                if (!server.version) await serverInfo;
                if (isCurrent()) setReady(AuthState.VALID);
            };

            try {
                // Use userId if available, otherwise fall back to username (for Subsonic/Navidrome)
                const userId = server.userId || server.username;

                if (!userId) {
                    throw new Error('No user ID or username available');
                }

                // First, try getUserInfo to check if current credentials are still valid
                logger.info('Authenticating server', { ...logContext, method: 'getUserInfo' });

                try {
                    const userInfo = await api.controller.getUserInfo({
                        apiClientProps: { serverId: server.id },
                        query: { id: userId, username: server.username },
                    });

                    if (!userInfo) {
                        throw new Error('Failed to get user info');
                    }

                    // Update server with user info (in case isAdmin changed)
                    updateServer(server.id, { isAdmin: userInfo.isAdmin });

                    logger.info('Server authentication successful', {
                        ...logContext,
                        isAdmin: userInfo.isAdmin,
                        method: 'getUserInfo',
                        userId: userInfo.id,
                    });

                    await complete();
                } catch (error) {
                    credentialsRejected = isRejectedCredentialsError(error);

                    // Only reauthenticate if it's a forbidden error AND password is saved
                    const password =
                        credentialsRejected && isCurrent() && server.savePassword && localSettings
                            ? await localSettings.passwordGet(server.id).catch(() => {
                                  // The keyring is locked, so the password was not tried.
                                  passwordUnreadable = true;
                                  return null;
                              })
                            : null;

                    // If not a forbidden error, or no password saved, rethrow the error
                    if (!password) throw error;

                    logger.info('Authenticating server', {
                        ...logContext,
                        method: 'authenticate',
                        reason: 'getUserInfo failed with forbidden error',
                        url: server.url,
                    });

                    const authData = await api.controller.authenticate(
                        server.url,
                        { legacy: false, password, username: server.username },
                        server.type,
                    );

                    if (!authData) {
                        throw new Error('Authentication failed: No data returned');
                    }

                    // Update server with new credentials
                    updateServer(server.id, {
                        credential: authData.credential,
                        isAdmin: authData.isAdmin,
                        userId: authData.userId,
                        username: authData.username,
                        ...(authData.ndCredential !== undefined && {
                            ndCredential: authData.ndCredential,
                        }),
                    });

                    logger.info('Server authentication successful', {
                        ...logContext,
                        isAdmin: authData.isAdmin,
                        method: 'authenticate',
                        userId: authData.userId,
                        username: authData.username,
                    });

                    await complete();
                }
            } catch (error) {
                // Switched server or signed out meanwhile (the API clients sign
                // out on an expired session themselves)
                if (!isCurrent()) return;

                const errorMessage = (error as Error).message || 'Authentication failed';

                if (isUnreachableError(error)) {
                    if (retryAttempt < MAX_NETWORK_RETRIES) {
                        logger.warn('Server authentication failed', {
                            ...logContext,
                            action: 'network_error_retry',
                            attempt: retryAttempt + 1,
                            error: errorMessage,
                            maxRetries: MAX_NETWORK_RETRIES,
                            retryDelayMs: NETWORK_RETRY_DELAY_MS,
                        });

                        await new Promise((resolve) => setTimeout(resolve, NETWORK_RETRY_DELAY_MS));
                        if (!isCurrent()) return;

                        // eslint-disable-next-line react-hooks/immutability
                        return authenticateServer(server, {
                            ...options,
                            retryAttempt: retryAttempt + 1,
                        });
                    }

                    logger.error('Server authentication failed', {
                        ...logContext,
                        action: 'network_error_max_retries_exceeded',
                        attempts: retryAttempt + 1,
                        error: errorMessage,
                    });

                    // Let the user into a library that is already in the local
                    // cache. Never clear credentials on a network failure -
                    // preserve them for when the server is back.
                    const canUseCache = background || (await hasCachedLibrary());
                    if (!isCurrent()) return;

                    if (canUseCache) {
                        toast.warn({
                            autoClose: 6000,
                            message: i18n.t('error.offlineCacheOnlyDescription') as string,
                            title: i18n.t('error.offlineCacheOnly') as string,
                        });
                        setReady(AuthState.VALID);
                        return;
                    }

                    setReady(AuthState.INVALID);
                    navigateRef.current(AppRoute.NO_NETWORK, { replace: true });
                    return;
                }

                logger.error('Server authentication failed', {
                    ...logContext,
                    credentialsRejected,
                    error: errorMessage,
                });

                // An unexpected answer is no reason to eject the user from a
                // library that is already on screen.
                if (background && !credentialsRejected) return;

                if (
                    credentialsRejected &&
                    !passwordUnreadable &&
                    server.savePassword &&
                    localSettings
                ) {
                    localSettings.passwordRemove(server.id);
                }

                toast.error({ message: errorMessage });

                // Log the user out by setting current server to null
                setCurrentServer(null);
                setReady(AuthState.INVALID);
            }
        },
        [updateServer, setCurrentServer],
    );

    useEffect(() => {
        const background = startedFromCacheRef.current;
        startedFromCacheRef.current = false;
        hasLaunched = true;

        const server = getServerById(serverId);

        if (!server) {
            logger.info('Server authentication invalid', {
                reason: serverId ? 'Server not found in store' : 'No server selected',
                serverId,
            });
            setReady(AuthState.INVALID);
            return undefined;
        }

        let cancelled = false;
        const isCurrent = () =>
            !cancelled && useAuthStore.getState().currentServer?.id === server.id;

        if (!background) setReady(AuthState.LOADING);
        authenticateServer(server, { background, isCurrent }).catch(console.error);

        return () => {
            cancelled = true;
        };
    }, [authenticateServer, serverId]);

    return ready;
};
