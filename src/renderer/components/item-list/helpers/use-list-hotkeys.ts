import { type RefObject, useRef } from 'react';
import { useNavigate } from 'react-router';

import { getTitlePath } from '/@/renderer/components/item-list/helpers/get-title-path';
import {
    ItemListStateActions,
    ItemListStateItemWithRequiredProperties,
} from '/@/renderer/components/item-list/helpers/item-list-state';
import { ItemControls } from '/@/renderer/components/item-list/types';
import { useHotkeys } from '/@/renderer/hooks/use-hotkeys';
import { useHotkeySettings, usePlayButtonBehavior } from '/@/renderer/store';
import { LibraryItem } from '/@/shared/types/domain-types';
import { Play } from '/@/shared/types/types';

const LIST_HOTKEY_OPTIONS = { preventDefault: false };

export const useListHotkeys = ({
    controls,
    focusContainerRef,
    focused,
    internalState,
    itemType,
    onShowPlayingSong,
}: {
    controls: ItemControls;
    focusContainerRef?: RefObject<HTMLElement | null>;
    focused: boolean;
    internalState: ItemListStateActions;
    itemType: LibraryItem;
    onShowPlayingSong?: () => void;
}) => {
    const { bindings } = useHotkeySettings();
    const playButtonBehavior = usePlayButtonBehavior();
    const navigate = useNavigate();
    const focusedRef = useRef(focused);
    focusedRef.current = focused;
    const internalStateRef = useRef(internalState);
    internalStateRef.current = internalState;

    const isListFocused = () => {
        const container = focusContainerRef?.current;
        if (container) {
            return container.contains(document.activeElement);
        }

        return focusedRef.current;
    };

    // These listen on the whole document, so the default action (Enter on a
    // focused button or link, Ctrl+A on page text) is only cancelled once the
    // list is known to have focus.
    const whenListFocused = (action: () => void) => (event: KeyboardEvent) => {
        if (!isListFocused()) return;
        event.preventDefault();
        action();
    };

    // Helper to check if item has required properties
    const hasRequiredStateItemProperties = (
        item: unknown,
    ): item is ItemListStateItemWithRequiredProperties => {
        return (
            typeof item === 'object' &&
            item !== null &&
            'id' in item &&
            typeof (item as any).id === 'string' &&
            '_serverId' in item &&
            typeof (item as any)._serverId === 'string' &&
            '_itemType' in item &&
            typeof (item as any)._itemType === 'string'
        );
    };

    useHotkeys([
        [
            'mod+a',
            whenListFocused(() => {
                const state = internalStateRef.current;
                if (state.isAllSelected()) {
                    state.deselectAll();
                } else {
                    state.selectAll();
                }
            }),
            LIST_HOTKEY_OPTIONS,
        ],
        [
            bindings.listPlayDefault.hotkey,
            whenListFocused(() => {
                // Play the FULL selection (every selected row), matching the
                // context-menu play path. `onPlaySelected` reads
                // internalState.getSelected() itself and guards empty selection.
                controls.onPlaySelected?.({
                    event: null,
                    internalState,
                    item: undefined,
                    itemType,
                    playType: playButtonBehavior,
                });
            }),
            LIST_HOTKEY_OPTIONS,
        ],
        [
            bindings.listPlayNow.hotkey,
            whenListFocused(() => {
                controls.onPlaySelected?.({
                    event: null,
                    internalState,
                    item: undefined,
                    itemType,
                    playType: Play.NOW,
                });
            }),
            LIST_HOTKEY_OPTIONS,
        ],
        [
            bindings.listPlayNext.hotkey,
            whenListFocused(() => {
                controls.onPlaySelected?.({
                    event: null,
                    internalState,
                    item: undefined,
                    itemType,
                    playType: Play.NEXT,
                });
            }),
            LIST_HOTKEY_OPTIONS,
        ],
        [
            bindings.listPlayLast.hotkey,
            whenListFocused(() => {
                controls.onPlaySelected?.({
                    event: null,
                    internalState,
                    item: undefined,
                    itemType,
                    playType: Play.LAST,
                });
            }),
            LIST_HOTKEY_OPTIONS,
        ],
        [
            bindings.listNavigateToPage.hotkey,
            whenListFocused(() => {
                const selected = internalState.getSelected();
                const validSelected = selected.filter(hasRequiredStateItemProperties);
                if (validSelected.length === 0) return;

                const item = validSelected[0];
                const path = getTitlePath(itemType, item.id);
                if (path) {
                    navigate(path, { state: { item } });
                }
            }),
            LIST_HOTKEY_OPTIONS,
        ],
        [
            bindings.listShowPlayingSong.hotkey,
            whenListFocused(() => {
                onShowPlayingSong?.();
            }),
            LIST_HOTKEY_OPTIONS,
        ],
    ]);
};
