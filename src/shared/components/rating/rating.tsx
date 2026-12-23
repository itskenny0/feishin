import { Rating as MantineRating, RatingProps as MantineRatingProps } from '@mantine/core';
import clsx from 'clsx';
import debounce from 'lodash/debounce';
import { useCallback, useMemo } from 'react';

import styles from './rating.module.css';

interface RatingProps extends MantineRatingProps {
    preventDefault?: boolean;
    stopPropagation?: boolean;
}

export const Rating = ({
    classNames,
    onChange,
    preventDefault = true,
    size,
    stopPropagation = true,
    style,
    ...props
}: RatingProps) => {
    const valueChange = useCallback(
        (rating: number) => {
            if (onChange) {
                if (rating === props.value) {
                    onChange(0);
                } else {
                    onChange(rating);
                }
            }
        },
        [onChange, props.value],
    );

    // One debounce per instance. The click-time callback is passed in, so a
    // re-render, track change or unmount inside the 100ms window neither drops
    // the rating nor applies it to a different item.
    const debouncedCommit = useMemo(
        () => debounce((commit: (rating: number) => void, rating: number) => commit(rating), 100),
        [],
    );

    // Stable classNames identity (per size/classNames inputs) so Mantine's
    // internal symbol memoization isn't invalidated by a fresh object each
    // render. The redundant `style={{ ...style }}` spread is dropped for the
    // same reason — pass the caller's style through untouched.
    const mergedClassNames = useMemo(
        () => ({
            root: clsx(styles.root, {
                [styles.lg]: size === 'lg',
                [styles.md]: size === 'md',
                [styles.sm]: size === 'sm',
                [styles.xl]: size === 'xl',
                [styles.xs]: size === 'xs',
            }),
            symbolBody: styles.symbolBody,
            ...classNames,
        }),
        [size, classNames],
    );

    return (
        <MantineRating
            classNames={mergedClassNames}
            style={style}
            {...props}
            onChange={(e) => {
                debouncedCommit(valueChange, e);
            }}
            onClick={(e) => {
                if (preventDefault) {
                    e.preventDefault();
                }
                if (stopPropagation) {
                    e.stopPropagation();
                }
            }}
        />
    );
};
