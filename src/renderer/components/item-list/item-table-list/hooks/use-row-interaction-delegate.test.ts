import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useRowInteractionDelegate } from '/@/renderer/components/item-list/item-table-list/hooks/use-row-interaction-delegate';

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

describe('useRowInteractionDelegate drop indicator', () => {
    afterEach(() => document.body.replaceChildren());

    it('keeps the indicator while other rows mount, and clears it when its own row is left', async () => {
        const root = document.body.appendChild(document.createElement('div'));
        const rows = ['t-1', 't-20'].map((rowKey) => {
            const row = root.appendChild(document.createElement('div'));
            row.setAttribute('data-row-index', rowKey);
            return row;
        });
        const report = async (index: number, edge: 'top' | null) => {
            const rowKey = rows[index].getAttribute('data-row-index');
            rows[index].dispatchEvent(
                new CustomEvent('itl:row-drag-over', { bubbles: true, detail: { edge, rowKey } }),
            );
            await frame();
        };
        renderHook(() =>
            useRowInteractionDelegate({
                containerRef: { current: root },
                enableRowHoverHighlight: false,
            }),
        );

        await report(0, 'top');
        await report(1, null);
        expect(rows[0].getAttribute('data-row-dragged-over')).toBe('top');

        await report(0, null);
        expect(rows[0].hasAttribute('data-row-dragged-over')).toBe(false);
    });
});
