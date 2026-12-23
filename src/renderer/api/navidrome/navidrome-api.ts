import { initClient, initContract } from '@ts-rest/core';
import axios, { AxiosError, AxiosRequestConfig, AxiosResponse, isAxiosError, Method } from 'axios';
import isElectron from 'is-electron';
import debounce from 'lodash/debounce';
import omitBy from 'lodash/omitBy';
import qs from 'qs';

import i18n from '/@/i18n/i18n';
import { validateResponse } from '/@/renderer/api/response-validation';
import { authenticationFailure } from '/@/renderer/api/utils';
import { markServerReachable, markServerUnreachable } from '/@/renderer/lib/network-status';
import { getServerById, useAuthStore } from '/@/renderer/store';
import { logger } from '/@/renderer/utils/logger';
import { getServerUrl } from '/@/renderer/utils/normalize-server-url';
import { ndType } from '/@/shared/api/navidrome/navidrome-types';
import { resultWithHeaders } from '/@/shared/api/utils';
import { toast } from '/@/shared/components/toast/toast';
import { ServerListItemWithCredential } from '/@/shared/types/domain-types';

const localSettings = isElectron() ? window.api.localSettings : null;

const c = initContract();

export const contract = c.router({
    addToPlaylist: {
        body: ndType._parameters.addToPlaylist,
        method: 'POST',
        path: 'playlist/:id/tracks',
        responses: {
            200: resultWithHeaders(ndType._response.addToPlaylist),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    authenticate: {
        body: ndType._parameters.authenticate,
        method: 'POST',
        path: 'auth/login',
        responses: {
            200: resultWithHeaders(ndType._response.authenticate),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    createPlaylist: {
        body: ndType._parameters.createPlaylist,
        method: 'POST',
        path: 'playlist',
        responses: {
            200: resultWithHeaders(ndType._response.createPlaylist),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    deleteArtistImage: {
        body: null,
        method: 'DELETE',
        path: 'artist/:id/image',
        responses: {
            200: resultWithHeaders(ndType._response.deleteArtistImage),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    deleteInternetRadioStation: {
        body: null,
        method: 'DELETE',
        path: 'radio/:id',
        responses: {
            200: resultWithHeaders(ndType._response.deleteInternetRadioStation),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    deleteInternetRadioStationImage: {
        body: null,
        method: 'DELETE',
        path: 'radio/:id/image',
        responses: {
            200: resultWithHeaders(ndType._response.deleteInternetRadioStationImage),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    deletePlaylist: {
        body: null,
        method: 'DELETE',
        path: 'playlist/:id',
        responses: {
            200: resultWithHeaders(ndType._response.deletePlaylist),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    deletePlaylistImage: {
        body: null,
        method: 'DELETE',
        path: 'playlist/:id/image',
        responses: {
            200: resultWithHeaders(ndType._response.deletePlaylistImage),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getAlbumArtistDetail: {
        method: 'GET',
        path: 'artist/:id',
        responses: {
            200: resultWithHeaders(ndType._response.albumArtist),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getAlbumArtistList: {
        method: 'GET',
        path: 'artist',
        query: ndType._parameters.albumArtistList,
        responses: {
            200: resultWithHeaders(ndType._response.albumArtistList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getAlbumDetail: {
        method: 'GET',
        path: 'album/:id',
        responses: {
            200: resultWithHeaders(ndType._response.album),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getAlbumList: {
        method: 'GET',
        path: 'album',
        query: ndType._parameters.albumList,
        responses: {
            200: resultWithHeaders(ndType._response.albumList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getGenreList: {
        method: 'GET',
        path: 'genre',
        query: ndType._parameters.genreList,
        responses: {
            200: resultWithHeaders(ndType._response.genreList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getPlaylistDetail: {
        method: 'GET',
        path: 'playlist/:id',
        responses: {
            200: resultWithHeaders(ndType._response.playlist),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getPlaylistList: {
        method: 'GET',
        path: 'playlist',
        query: ndType._parameters.playlistList,
        responses: {
            200: resultWithHeaders(ndType._response.playlistList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getPlaylistSongList: {
        method: 'GET',
        path: 'playlist/:id/tracks',
        query: ndType._parameters.songList,
        responses: {
            200: resultWithHeaders(ndType._response.playlistSongList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getQueue: {
        method: 'GET',
        path: 'queue',
        responses: {
            200: resultWithHeaders(ndType._response.queue),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getRadioList: {
        method: 'GET',
        path: 'radio',
        query: ndType._parameters.radioList,
        responses: {
            200: resultWithHeaders(ndType._response.radioList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getSongDetail: {
        method: 'GET',
        path: 'song/:id',
        responses: {
            200: resultWithHeaders(ndType._response.song),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getSongList: {
        method: 'GET',
        path: 'song',
        query: ndType._parameters.songList,
        responses: {
            200: resultWithHeaders(ndType._response.songList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getTagList: {
        method: 'GET',
        path: 'tag',
        query: ndType._parameters.tagList,
        responses: {
            200: resultWithHeaders(ndType._response.tagList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    getUserList: {
        method: 'GET',
        path: 'user',
        query: ndType._parameters.userList,
        responses: {
            200: resultWithHeaders(ndType._response.userList),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    movePlaylistItem: {
        body: ndType._parameters.moveItem,
        method: 'PUT',
        path: 'playlist/:playlistId/tracks/:trackNumber',
        responses: {
            200: resultWithHeaders(ndType._response.moveItem),
            400: resultWithHeaders(ndType._response.error),
        },
    },
    removeFromPlaylist: {
        body: null,
        method: 'DELETE',
        path: 'playlist/:id/tracks',
        query: ndType._parameters.removeFromPlaylist,
        responses: {
            200: resultWithHeaders(ndType._response.removeFromPlaylist),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    saveQueue: {
        body: ndType._parameters.saveQueue,
        method: 'POST',
        path: 'queue',
        responses: {
            200: resultWithHeaders(ndType._response.saveQueue),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    shareItem: {
        body: ndType._parameters.shareItem,
        method: 'POST',
        path: 'share',
        responses: {
            200: resultWithHeaders(ndType._response.shareItem),
            404: resultWithHeaders(ndType._response.error),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    updateInternetRadioStation: {
        body: ndType._parameters.updateInternetRadioStation,
        method: 'PUT',
        path: 'radio/:id',
        responses: {
            200: resultWithHeaders(ndType._response.updateInternetRadioStation),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    updatePlaylist: {
        body: ndType._parameters.updatePlaylist,
        method: 'PUT',
        path: 'playlist/:id',
        responses: {
            200: resultWithHeaders(ndType._response.updatePlaylist),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    uploadArtistImage: {
        body: ndType._parameters.uploadArtistImage,
        method: 'POST',
        path: 'artist/:id/image',
        responses: {
            200: resultWithHeaders(ndType._response.uploadArtistImage),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    uploadInternetRadioStationImage: {
        body: ndType._parameters.uploadInternetRadioStationImage,
        method: 'POST',
        path: 'radio/:id/image',
        responses: {
            200: resultWithHeaders(ndType._response.uploadInternetRadioStationImage),
            500: resultWithHeaders(ndType._response.error),
        },
    },
    uploadPlaylistImage: {
        body: ndType._parameters.uploadPlaylistImage,
        method: 'POST',
        path: 'playlist/:id/image',
        responses: {
            200: resultWithHeaders(ndType._response.uploadPlaylistImage),
            500: resultWithHeaders(ndType._response.error),
        },
    },
});

// Transport-level ceiling so a hung TCP connection can't pin a request
// forever (axios has no default timeout). 30s is generous for slow library
// scans / large fetches but bounded enough that the UI recovers. Applies only
// to these JSON API/metadata calls — audio stream URLs are plain string URLs
// handled by the <audio> element and are untouched.
const REQUEST_TIMEOUT_MS = 30_000;

const axiosClient = axios.create({ timeout: REQUEST_TIMEOUT_MS });

axiosClient.defaults.paramsSerializer = (params) => {
    return qs.stringify(params, { arrayFormat: 'repeat' });
};

const parsePath = (fullPath: string) => {
    const [path, params] = fullPath.split('?');

    // qs drops everything after the 1000th parameter by default
    const parsedParams = qs.parse(params, { parameterLimit: Infinity });

    // Convert indexed object to array
    const newParams: Record<string, unknown> = {};
    Object.keys(parsedParams).forEach((key) => {
        const isIndexedArrayObject =
            typeof parsedParams[key] === 'object' &&
            Object.keys(parsedParams[key] || {}).includes('0');

        if (!isIndexedArrayObject) {
            newParams[key] = parsedParams[key];
        } else {
            newParams[key] = Object.values(parsedParams[key] || {});
        }
    });

    const notNilParams = omitBy(newParams, (value) => value === 'undefined' || value === 'null');

    return {
        params: notNilParams,
        path,
    };
};

// Survive on `error.config`, so a rejected response knows its server.
interface NdRequestConfig extends AxiosRequestConfig {
    ndRetries?: number;
    ndServerId?: string;
}

const MAX_AUTH_RETRIES = 2;
// Further logins would only prolong the server's rate limit.
const LOGIN_RATE_LIMIT_COOLDOWN_MS = 20_000;
const TOKEN_WRITE_INTERVAL_MS = 60_000;

const NO_PASSWORD_ERROR = new Error('No saved password');

const limitedFail = debounce(authenticationFailure, 1000);

const lastTokenWrite = new Map<string, number>();

// One login per server at a time. Every request that needs it waits for the same one.
const pendingLogins = new Map<string, Promise<string>>();

const login = async (server: ServerListItemWithCredential): Promise<string> => {
    const password = await localSettings!.passwordGet(server.id);
    if (password === null) throw NO_PASSWORD_ERROR;

    // Do not use axiosClient. Instead, manually make a post
    const res = await axios.post(
        `${getServerUrl(server)}/auth/login`,
        { password, username: server.username },
        { timeout: REQUEST_TIMEOUT_MS },
    );

    const token = res.data.token;
    // Signing out turns savePassword off. Don't bring back a session that was
    // ended, or a server that was deleted, in the meantime.
    if (getServerById(server.id)?.savePassword) {
        useAuthStore.getState().actions.updateServer(server.id, {
            credential: `u=${encodeURIComponent(server.username)}&s=${res.data.subsonicSalt}&t=${res.data.subsonicToken}`,
            ndCredential: token,
        });
        lastTokenWrite.set(server.id, Date.now());
    }

    return token;
};

const loginOnce = (server: ServerListItemWithCredential): Promise<string> => {
    const pending = pendingLogins.get(server.id);
    if (pending) return pending;

    const release = () => pendingLogins.delete(server.id);
    const promise = login(server);
    pendingLogins.set(server.id, promise);
    promise.then(release, (error) => {
        const status = isAxiosError(error) ? error.response?.status : undefined;

        if (error === NO_PASSWORD_ERROR || status === 401 || status === 403) {
            release();
            limitedFail(server);
            return;
        }

        // Not a verdict on the password, so keep it. Don't log the error itself:
        // its request config holds the password.
        logger.warn('Automatic sign-in failed - preserving credentials', {
            code: isAxiosError(error) ? error.code : undefined,
            status,
        });
        if (status === 429) {
            toast.error({
                message: i18n.t('error.loginRateError') as string,
                title: i18n.t('error.sessionExpiredError') as string,
            });
            setTimeout(release, LOGIN_RATE_LIMIT_COOLDOWN_MS);
        } else {
            release();
        }
    });

    return promise;
};

axiosClient.interceptors.response.use(
    (response) => {
        const serverId = (response.config as NdRequestConfig).ndServerId;
        const token = response.headers['x-nd-authorization'] as string | undefined;

        // Navidrome refreshes the token on every response. The old one stays valid
        // for its session timeout, so don't rewrite the persisted store each time.
        // Without a stored one the server was signed out or deleted in the meantime.
        if (serverId && token) {
            const stored = getServerById(serverId)?.ndCredential;
            const isRecent =
                Date.now() - (lastTokenWrite.get(serverId) ?? 0) < TOKEN_WRITE_INTERVAL_MS;

            if (stored && token !== stored && !isRecent) {
                useAuthStore.getState().actions.updateServer(serverId, { ndCredential: token });
                lastTokenWrite.set(serverId, Date.now());
            }
        }

        // A real response means the server is reachable — clear any prior
        // unreachable override so connectivity-gated work can resume.
        markServerReachable();

        return response;
    },
    async (error) => {
        const config = error.config as NdRequestConfig | undefined;
        const currentServer = useAuthStore.getState().currentServer;

        // Logins and requests to another server say nothing about this session.
        if (
            error.response?.status !== 401 ||
            !config?.ndServerId ||
            config.ndServerId !== currentServer?.id
        ) {
            throw error;
        }

        const retries = config.ndRetries ?? 0;
        // The token of a new login was rejected as well, or it keeps changing.
        if (retries >= MAX_AUTH_RETRIES) throw error;

        const retry = (token: string, ndRetries: number) =>
            axiosClient.request({
                ...config,
                headers: { ...config.headers, 'x-nd-authorization': `Bearer ${token}` },
                ndRetries,
            } as NdRequestConfig);

        // The token was replaced while this request was in flight.
        const stored = currentServer.ndCredential;
        if (stored && config.headers?.['x-nd-authorization'] !== `Bearer ${stored}`) {
            return retry(stored, retries + 1);
        }

        if (localSettings && currentServer.savePassword) {
            const token = await loginOnce(currentServer).catch((loginError: unknown) => {
                throw isAxiosError(loginError) ? loginError : error;
            });
            return retry(token, MAX_AUTH_RETRIES);
        }

        limitedFail(currentServer);
        throw error;
    },
);

export const ndApiClient = (args: {
    forceRemoteUrl?: boolean;
    server: null | ServerListItemWithCredential;
    signal?: AbortSignal;
    url?: string;
}) => {
    const { forceRemoteUrl, server, signal, url } = args;

    return initClient(contract, {
        api: async ({ body, headers, method, path, route }) => {
            let baseUrl: string | undefined;
            let token: string | undefined;

            const { params, path: api } = parsePath(path);

            if (server) {
                const serverUrl = getServerUrl(server, forceRemoteUrl);
                baseUrl = serverUrl ? `${serverUrl}/api` : undefined;
                token = server?.ndCredential;
            } else {
                baseUrl = url;
            }

            try {
                const pendingLogin = server && pendingLogins.get(server.id);
                if (pendingLogin) token = await pendingLogin.catch(() => token);

                const config: NdRequestConfig = {
                    data: body,
                    headers: {
                        ...headers,
                        ...(token && { 'x-nd-authorization': `Bearer ${token}` }),
                    },
                    method: method as Method,
                    ndServerId: server?.id,
                    params,
                    signal,
                    url: `${baseUrl}/${api}`,
                };
                const result = await axiosClient.request(config);
                validateResponse({
                    controller: 'Navidrome',
                    method,
                    path: api,
                    response: { data: result.data, headers: result.headers },
                    route,
                    status: result.status,
                });
                return {
                    body: { data: result.data, headers: result.headers },
                    headers: result.headers as any,
                    status: result.status,
                };
            } catch (e: unknown) {
                if (isAxiosError(e)) {
                    if (
                        e.code === 'ERR_NETWORK' ||
                        e.code === 'ECONNABORTED' ||
                        e.code === 'ETIMEDOUT'
                    ) {
                        // Transport failure (connection refused / timeout) — the
                        // server is unreachable, not merely returning an error.
                        markServerUnreachable();
                        throw Object.assign(new Error(i18n.t('error.networkError') as string), {
                            code: e.code,
                        });
                    }

                    const error = e as AxiosError;
                    const response = error.response as AxiosResponse;
                    validateResponse({
                        controller: 'Navidrome',
                        method,
                        path: api,
                        response: { data: response?.data, headers: response?.headers },
                        route,
                        status: response?.status,
                    });
                    return {
                        body: { data: response?.data, headers: response?.headers },
                        headers: response?.headers as any,
                        status: response?.status,
                    };
                }
                throw e;
            }
        },
        baseHeaders: {
            'Content-Type': 'application/json',
        },
        baseUrl: '',
        jsonQuery: false,
    });
};
