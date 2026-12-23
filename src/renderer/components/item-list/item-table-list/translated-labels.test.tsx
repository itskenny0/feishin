// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core';
import { act, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';

import i18n, { loadLanguage } from '/@/i18n/i18n';
import { SONG_TABLE_COLUMNS } from '/@/renderer/components/item-list/item-table-list/default-columns';
import {
    CLIENT_SIDE_SONG_FILTERS,
    ListSortByDropdownControlled,
} from '/@/renderer/features/shared/components/list-sort-by-dropdown';
import { PlayTooltip } from '/@/renderer/features/shared/components/play-button-group';
import { LibraryItem, SongListSort } from '/@/shared/types/domain-types';
import { Play, TableColumn } from '/@/shared/types/types';

const titleColumn = () => SONG_TABLE_COLUMNS.find((column) => column.value === TableColumn.TITLE)!;

describe('labels held in module constants', () => {
    beforeAll(async () => {
        await loadLanguage('de');
    });

    // The modules above were imported while the language was still English
    it('follow a language switch', async () => {
        render(
            <MantineProvider>
                <PlayTooltip type={Play.NEXT}>
                    <button />
                </PlayTooltip>
                <ListSortByDropdownControlled
                    filters={CLIENT_SIDE_SONG_FILTERS}
                    itemType={LibraryItem.SONG}
                    setSortBy={() => {}}
                    sortBy={SongListSort.ARTIST}
                />
            </MantineProvider>,
        );

        const read = () => [
            titleColumn().label,
            screen.getAllByRole('button')[0].getAttribute('aria-label'),
            screen.getAllByRole('button')[1].textContent,
        ];
        const english = read();

        await act(() => i18n.changeLanguage('de'));
        const german = read();

        expect(german).toEqual([
            i18n.t('table.config.label.title', { postProcess: 'titleCase' }),
            i18n.t('player.addNext'),
            i18n.t('filter.artist'),
        ]);
        german.forEach((label, index) => expect(label).not.toBe(english[index]));
    });
});
