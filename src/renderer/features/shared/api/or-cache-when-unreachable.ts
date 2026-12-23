import { LibraryCacheDb } from '/@/renderer/cache';
import { getActiveCacheDbFor } from '/@/renderer/cache/db';
import { getIsOnline } from '/@/renderer/lib/network-status';

// For cache readers that refuse an incomplete or approximate answer while
// online. A transport failure marks the server unreachable, so the request that
// discovers the outage reads the cache again instead of coming back empty.
export const orCacheWhenUnreachable = <T>(
    serverId: string | undefined,
    request: Promise<T>,
    read: (db: LibraryCacheDb) => Promise<T | undefined>,
): Promise<T> =>
    request.catch(async (err) => {
        const db = getActiveCacheDbFor(serverId ?? '');
        const cached = db && !getIsOnline() ? await read(db) : undefined;
        if (cached !== undefined) return cached;
        throw err;
    });
