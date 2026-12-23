import { afterEach, describe, expect, it, vi } from 'vitest';

import { removeLegacyServiceWorker } from './remove-legacy-service-worker';

const registration = (scope: string) => ({ scope, unregister: vi.fn(async () => true) });

afterEach(() => vi.unstubAllGlobals());

describe('removeLegacyServiceWorker', () => {
    it('removes only the /assets/ worker and its caches', async () => {
        const legacy = registration('https://host/music/assets/');
        const other = registration('https://host/other/');
        const names = [
            'workbox-precache-v2-https://host/music/assets/',
            'workbox-precache-v2-https://host/other/',
        ];
        const remove = vi.fn(async () => true);
        vi.stubGlobal('caches', { delete: remove, keys: async () => names });
        vi.stubGlobal('navigator', {
            serviceWorker: { getRegistrations: async () => [legacy, other] },
        });

        await removeLegacyServiceWorker();

        expect(legacy.unregister).toHaveBeenCalledOnce();
        expect(other.unregister).not.toHaveBeenCalled();
        expect(remove.mock.calls).toEqual([[names[0]]]);
    });
});
