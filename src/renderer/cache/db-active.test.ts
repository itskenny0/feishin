import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';

import {
    awaitActiveCacheDb,
    closeCacheDb,
    getActiveCacheDb,
    getActiveCacheDbFor,
    openCacheDb,
    setActiveCacheDb,
} from './db';

import { useAuthStore } from '/@/renderer/store/auth.store';

const selectServer = (id: null | string) =>
    useAuthStore.setState({ currentServer: id ? ({ id, userId: 'u' } as never) : null });

afterEach(async () => {
    selectServer(null);
    await closeCacheDb('a', 'u');
    await closeCacheDb('b', 'u');
    await setActiveCacheDb(undefined, undefined);
});

describe('active cache db', () => {
    it('a slower superseded open does not steal the active db back', async () => {
        await openCacheDb('b', 'u'); // B's handle is cached, so reopening it is fast
        // Switch to A (a cold open), then straight back to B before A finishes.
        const slowA = openCacheDb('a', 'u');
        await openCacheDb('b', 'u');
        await slowA;
        expect(getActiveCacheDb()?.name).toBe('feishin-cache:b:u');
    });

    it('opening the same db twice at once uses a single handle', async () => {
        const [first, second] = await Promise.all([openCacheDb('a', 'u'), openCacheDb('a', 'u')]);
        expect(first).toBeDefined();
        expect(second).toBe(first);
        expect(getActiveCacheDb()).toBe(first);
    });

    it('an open that a sign-out overtook does not resurrect the active db', async () => {
        const pending = openCacheDb('a', 'u');
        await setActiveCacheDb(undefined, undefined);
        await pending;
        expect(getActiveCacheDb()).toBeUndefined();
    });

    it('does not serve the previous server while the next one opens', async () => {
        await openCacheDb('a', 'u');
        const pending = openCacheDb('b', 'u');
        expect(getActiveCacheDb()).toBeUndefined();
        await pending;
        expect(getActiveCacheDb()?.name).toBe('feishin-cache:b:u');
    });
});

describe('active cache db around a server switch', () => {
    it('stops serving the previous server as soon as another one is selected', async () => {
        selectServer('a');
        await openCacheDb('a', 'u');
        expect(getActiveCacheDb()?.name).toBe('feishin-cache:a:u');

        selectServer('b');
        expect(getActiveCacheDb()).toBeUndefined();
        expect(getActiveCacheDbFor('a')).toBeUndefined();
        const waiting = awaitActiveCacheDb();
        await openCacheDb('b', 'u');
        expect((await waiting)?.name).toBe('feishin-cache:b:u');
    });

    it('does not hand an open that a switch overtook to the next server', async () => {
        selectServer('a');
        const waiting = awaitActiveCacheDb();
        const opening = openCacheDb('a', 'u');
        selectServer('b');
        await opening;
        expect(getActiveCacheDb()).toBeUndefined();

        await openCacheDb('b', 'u');
        expect((await waiting)?.name).toBe('feishin-cache:b:u');
    });

    it('keeps the db when a server the user has left is reopened late', async () => {
        selectServer('b');
        await openCacheDb('b', 'u');
        await openCacheDb('a', 'u');
        expect(getActiveCacheDb()?.name).toBe('feishin-cache:b:u');
    });
});
