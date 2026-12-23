import {
    Accordion as MantineAccordion,
    AccordionProps as MantineAccordionProps,
} from '@mantine/core';
import { KeyboardEvent } from 'react';

import styles from './accordion.module.css';

import { Icon } from '/@/shared/components/icon/icon';

export interface AccordionProps extends Omit<
    MantineAccordionProps,
    'defaultValue' | 'multiple' | 'onChange'
> {
    defaultValue?: string | string[];
    multiple?: boolean;
    onChange?: (value: null | string | string[]) => void;
}

export const Accordion = ({ children, classNames, ...props }: AccordionProps) => {
    return (
        <MantineAccordion
            chevron={<Icon icon="arrowUpS" size="lg" />}
            classNames={{
                chevron: styles.chevron,
                control: styles.control,
                panel: styles.panel,
                ...classNames,
            }}
            {...props}
        >
            {children}
        </MantineAccordion>
    );
};

// For a section header that contains its own buttons, so it cannot be a <button>
// itself: restores the focus and Enter / Space activation a button would have.
export const DIV_CONTROL_PROPS = {
    component: 'div',
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        // Keys pressed on a nested button must not also toggle the section.
        if (event.target !== event.currentTarget) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.currentTarget.click();
    },
    role: 'button',
    style: { userSelect: 'none' },
    tabIndex: 0,
} as const;

Accordion.Control = MantineAccordion.Control;
Accordion.Item = MantineAccordion.Item;
Accordion.Panel = MantineAccordion.Panel;
