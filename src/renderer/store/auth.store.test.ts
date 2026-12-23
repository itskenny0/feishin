import { afterEach, describe, expect, it } from 'vitest';

import { useAuthStore } from './auth.store';

const server = { credential: 'x', id: 'a', name: 'A', type: 'jellyfin', url: '', username: 'u' };

afterEach(() => useAuthStore.setState({ currentServer: null, serverList: {} }));

describe('updateServer', () => {
    it('updates a stored server and the current one', () => {
        const { addServer, setCurrentServer, updateServer } = useAuthStore.getState().actions;
        addServer(server as never);
        setCurrentServer(server as never);
        updateServer('a', { isAdmin: true });
        expect(useAuthStore.getState().serverList.a.isAdmin).toBe(true);
        expect(useAuthStore.getState().currentServer?.isAdmin).toBe(true);
    });

    it('does not bring back a server that was removed before its answer arrived', () => {
        const { addServer, deleteServer, updateServer } = useAuthStore.getState().actions;
        addServer(server as never);
        deleteServer('a');
        updateServer('a', { isAdmin: false });
        expect(useAuthStore.getState().serverList).toEqual({});
    });
});
