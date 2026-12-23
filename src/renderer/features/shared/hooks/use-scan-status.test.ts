import { describe, expect, it, vi } from 'vitest';

const { prepareExplicitRefresh } = vi.hoisted(() => ({ prepareExplicitRefresh: vi.fn() }));

vi.mock('/@/renderer/cache', () => ({ prepareExplicitRefresh }));
vi.mock('/@/renderer/features/shared/api/shared-api', () => ({ sharedQueries: {} }));
vi.mock('/@/renderer/lib/react-query', () => ({
    queryClient: { invalidateQueries: vi.fn() },
}));
vi.mock('/@/renderer/store', () => ({ useCurrentServerId: () => 's' }));

import { startScanWatch } from './use-scan-status';

import { eventEmitter } from '/@/renderer/events/event-emitter';
import { LibraryItem } from '/@/shared/types/domain-types';

describe('scan watch', () => {
    it.each([
        ['a rescan', () => startScanWatch('s')],
        [
            'a tag edit',
            () =>
                eventEmitter.emit('TAG_EDITED', {
                    id: ['a'],
                    itemType: LibraryItem.SONG,
                    serverId: 's',
                }),
        ],
    ])('refreshes after %s even if no scan is ever seen', (_, start) => {
        vi.useFakeTimers();
        prepareExplicitRefresh.mockClear();
        const onRefresh = vi.fn();
        eventEmitter.on('ITEM_LIST_REFRESH', onRefresh);

        start();
        vi.advanceTimersByTime(29_000);
        expect(prepareExplicitRefresh).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1000);
        expect(prepareExplicitRefresh).toHaveBeenCalledWith('all');
        expect(onRefresh).toHaveBeenCalledWith({ key: '*' });

        eventEmitter.off('ITEM_LIST_REFRESH', onRefresh);
        vi.useRealTimers();
    });
});
