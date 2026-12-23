import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { AddServerForm } from '/@/renderer/features/servers/components/add-server-form';

const renderForm = () =>
    render(
        <MantineProvider env="test">
            <AddServerForm onCancel={() => {}} />
        </MantineProvider>,
    );

describe('AddServerForm', () => {
    afterEach(cleanup);

    it('confirms a non-Jellyfin type inside the form and keeps what was typed', () => {
        renderForm();
        fireEvent.change(screen.getByLabelText(/server name/i), { target: { value: 'Mine' } });
        fireEvent.change(screen.getByLabelText(/url/i, { selector: 'input[required]' }), {
            target: { value: 'http://server.example' },
        });
        fireEvent.change(screen.getByLabelText(/username/i), { target: { value: 'demo' } });
        const add = screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement;

        fireEvent.click(screen.getByRole('button', { name: /other server types/i }));
        fireEvent.click(screen.getByRole('radio', { hidden: true, name: 'Navidrome' }));
        // Nothing can be added as Jellyfin while the choice is unanswered
        expect(add.disabled).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Continue with Navidrome' }));

        const navidrome = screen.getByRole('radio', { hidden: true, name: 'Navidrome' });
        expect(navidrome.getAttribute('aria-checked')).toBe('true');
        expect((screen.getByLabelText(/server name/i) as HTMLInputElement).value).toBe('Mine');
        expect(add.disabled).toBe(false);
    });

    it('allows submitting an account without a password', () => {
        renderForm();
        fireEvent.change(screen.getByLabelText(/url/i, { selector: 'input[required]' }), {
            target: { value: 'http://server.example' },
        });
        fireEvent.change(screen.getByLabelText(/username/i), { target: { value: 'demo' } });

        const add = screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement;
        expect(add.disabled).toBe(false);
    });
});
