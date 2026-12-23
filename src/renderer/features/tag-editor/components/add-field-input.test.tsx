import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AddFieldInput } from './add-field-input';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// jsdom has no layout; Mantine scrolls the highlighted option into view.
Element.prototype.scrollIntoView = () => {};

afterEach(cleanup);

const setup = () => {
    const onAddField = vi.fn();
    render(
        <MantineProvider>
            <AddFieldInput
                availableFields={[{ label: 'Comment', value: 'comment' }]}
                existingFieldKeys={[]}
                onAddField={onAddField}
            />
        </MantineProvider>,
    );
    return { input: screen.getByPlaceholderText('page.itemDetail.addField'), onAddField };
};

const type = (input: HTMLElement, value: string) => {
    fireEvent.focus(input);
    fireEvent.click(input);
    fireEvent.change(input, { target: { value } });
};

describe('AddFieldInput', () => {
    it('adds only the highlighted option on arrow + Enter, not the typed fragment', () => {
        const { input, onAddField } = setup();
        type(input, 'com');
        fireEvent.keyDown(input, { code: 'ArrowDown', key: 'ArrowDown' });
        fireEvent.keyDown(input, { code: 'Enter', key: 'Enter' });
        expect(onAddField.mock.calls).toEqual([['comment']]);
    });

    it('adds a typed tag on the first Enter after a mouse pick', () => {
        const { input, onAddField } = setup();
        type(input, 'com');
        fireEvent.click(screen.getByRole('option', { hidden: true, name: 'Comment' }));
        type(input, 'mytag');
        fireEvent.keyDown(input, { code: 'Enter', key: 'Enter' });
        expect(onAddField.mock.calls).toEqual([['comment'], ['MYTAG']]);
    });
});
