import 'fake-indexeddb/auto';
import type { CachedAlbum } from '/@/renderer/cache/types';

import { expect, it } from 'vitest';

import { LibraryCacheDb } from '/@/renderer/cache/db';
import { readInBatches } from '/@/renderer/cache/read-in-batches';

it('reads every row once, in key order, for any table size', async () => {
    const db = new LibraryCacheDb('read-in-batches');
    await db.open();
    // A partial last batch, an exact multiple of the batch size, and no rows.
    for (const count of [5, 4, 0]) {
        const ids = Array.from({ length: count }, (_, i) => `album-${i}`);
        await db.albums.clear();
        await db.albums.bulkPut(ids.map((Id) => ({ Id }) as CachedAlbum));

        const read: string[] = [];
        for await (const batch of readInBatches(db.albums, 2)) {
            expect(batch.length).toBeLessThanOrEqual(2);
            read.push(...batch.map((row) => row.Id));
        }
        expect(read).toEqual(ids);
    }
    db.close();
});
