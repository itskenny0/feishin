import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MenuContent } from './menu-content';

import { ContextMenu } from '/@/shared/components/context-menu/context-menu';

const Hidden = () => null;

describe('MenuContent', () => {
    it('collapses stacked and trailing dividers once the menu opens', async () => {
        render(
            <MantineProvider>
                <ContextMenu>
                    <ContextMenu.Target>
                        <div>target</div>
                    </ContextMenu.Target>
                    <MenuContent>
                        <ContextMenu.Item>Play</ContextMenu.Item>
                        <ContextMenu.Divider />
                        <Hidden />
                        <ContextMenu.Divider />
                        <ContextMenu.Item>Info</ContextMenu.Item>
                        <ContextMenu.Divider />
                        <Hidden />
                    </MenuContent>
                </ContextMenu>
            </MantineProvider>,
        );

        await act(async () => {
            fireEvent.contextMenu(screen.getByText('target'));
        });

        expect(
            screen
                .getAllByRole('separator')
                .map((node) => node.getAttribute('data-divider-orphan')),
        ).toEqual([null, 'true', 'true']);
    });
});
