const BATCH_SIZE = 500;

// The part of a Dexie table the reader uses. The full `Table` type is invariant
// in its row type, so entity tables would not be accepted.
export interface BatchTable<TRow> {
    where: (index: string) => {
        above: (key: number | string) => {
            limit: (count: number) => { toArray: () => PromiseLike<TRow[]> };
        };
    };
}

/**
 * Read a whole table in primary-key order (the order `toArray()` returns), one
 * bounded IndexedDB request per batch. A single `toArray()` deserializes every
 * row in one task, which freezes the main thread for seconds on a large
 * library, and paging with `offset()` walks all earlier rows again per page.
 */
export async function* readInBatches<TRow extends { Id: string }>(
    table: BatchTable<TRow>,
    batchSize: number = BATCH_SIZE,
): AsyncGenerator<TRow[]> {
    let lastId: number | string = -Infinity;
    for (;;) {
        const batch: TRow[] = await table.where(':id').above(lastId).limit(batchSize).toArray();
        yield batch;
        if (batch.length < batchSize) return;
        lastId = batch[batch.length - 1].Id;
    }
}
