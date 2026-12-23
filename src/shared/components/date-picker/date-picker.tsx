import type { DateInputProps as MantineDateInputProps } from '@mantine/dates';

import { DateInput as MantineDateInput } from '@mantine/dates';
import clsx from 'clsx';
// Here, not in the app entry, so the dates chunk is not loaded at startup.
import '@mantine/dates/styles.css';

import styles from './date-picker.module.css';

interface DateInputProps extends MantineDateInputProps {
    maxWidth?: number | string;
    width?: number | string;
}

export const DateInput = ({
    classNames,
    clearable = false,
    maxWidth,
    size = 'sm',
    style,
    width,
    ...props
}: DateInputProps) => {
    return (
        <MantineDateInput
            classNames={{
                description: styles.description,
                input: clsx(styles.input, {
                    [styles.clearable]: clearable,
                }),
                label: styles.label,
                required: styles.required,
                root: styles.root,
                section: styles.section,
                ...classNames,
            }}
            clearable={clearable}
            clearButtonProps={{
                className: styles.clearButton,
            }}
            size={size}
            style={{ maxWidth, width, ...style }}
            {...props}
        />
    );
};
