import { MantineProvider } from '@mantine/core';
import { fireEvent, render } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { Rating } from './rating';

beforeAll(() => {
    vi.stubGlobal('matchMedia', () => ({
        addEventListener: () => {},
        matches: false,
        removeEventListener: () => {},
    }));
});

const ui = (onChange: (value: number) => void) => (
    <MantineProvider>
        <Rating onChange={onChange} />
    </MantineProvider>
);

describe('Rating', () => {
    // Real timers: lodash's debounce captures Date.now before fake timers can.
    it('commits a click on the 4th star with the click-time callback after a re-render and unmount', async () => {
        const atClick = vi.fn();
        const afterwards = vi.fn();
        const view = render(ui(atClick));

        fireEvent.click(view.container.querySelectorAll('label')[4]);
        view.rerender(ui(afterwards));
        view.unmount();
        await vi.waitFor(() => expect(atClick.mock.calls).toEqual([[4]]));

        expect(afterwards).not.toHaveBeenCalled();
    });
});
