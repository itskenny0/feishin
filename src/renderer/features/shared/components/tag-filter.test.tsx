import { act, fireEvent, render, screen } from '@testing-library/react';
import { Suspense, use, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-query', () => ({
    useSuspenseQuery: () => ({
        data: { tags: [{ name: 'mood', options: [] }] },
    }),
}));
vi.mock('/@/renderer/features/shared/api/shared-api', () => ({
    sharedQueries: { tagList: () => ({}) },
}));
vi.mock('/@/renderer/store', () => ({ useCurrentServerId: () => 's' }));
vi.mock('/@/renderer/components/select-with-invalid-data', () => ({
    MultiSelectWithInvalidData: ({ onChange, value }: any) => (
        <>
            <output>{value.join(',')}</output>
            <button onClick={() => onChange([...value, 'a'])}>a</button>
            <button onClick={() => onChange([...value, 'b'])}>b</button>
        </>
    ),
}));

import { TagFilters } from './tag-filter';

import { LibraryItem } from '/@/shared/types/domain-types';

// The filtered list never loads, as with a server that has not answered yet.
const pending = new Promise<never>(() => {});

const List = ({ filtered }: { filtered: boolean }) => {
    if (filtered) use(pending);
    return null;
};

const sent = vi.fn();

const Page = () => {
    const [query, setQuery] = useState<Record<string, any>>({ _custom: { mood: ['old'] } });
    return (
        <Suspense fallback={null}>
            <TagFilters
                query={query}
                setCustom={(custom) => {
                    sent(custom);
                    setQuery({ _custom: custom });
                }}
                type={LibraryItem.ALBUM}
            />
            <button onClick={() => setQuery({})}>reset</button>
            <List filtered={Boolean(query._custom?.mood.length > 1)} />
        </Suspense>
    );
};

const chips = () => screen.getByRole('status').textContent;

describe('TagFilters', () => {
    it('keeps every pick while the list loads and clears on reset', async () => {
        render(<Page />);

        await act(async () => void fireEvent.click(screen.getByText('a')));
        expect(chips()).toBe('old,a');

        await act(async () => void fireEvent.click(screen.getByText('b')));
        expect(chips()).toBe('old,a,b');
        expect(sent).toHaveBeenLastCalledWith({ mood: ['old', 'a', 'b'] });

        await act(async () => void fireEvent.click(screen.getByText('reset')));
        expect(chips()).toBe('');
    });
});
