import { memo } from 'react';

import styles from './home-skeleton.module.css';

import { Skeleton } from '/@/shared/components/skeleton/skeleton';

const SKELETON_RADIUS = 'var(--theme-radius-md)';
const SKELETON_RADIUS_SM = 'var(--theme-radius-sm)';

interface GenreGridSkeletonProps {
    tileCount?: number;
}

/**
 * Title strip + tile grid fallback for `FeaturedGenres`. Tile dimensions mirror
 * `featured-genres.module.css` (min-height 4.25rem, 220px min column).
 */
export const GenreGridSkeleton = memo(({ tileCount = 12 }: GenreGridSkeletonProps) => {
    return (
        <div className={styles.genreSection}>
            <Skeleton borderRadius={SKELETON_RADIUS_SM} enableAnimation height={24} width="25%" />
            <div className={styles.genreGrid}>
                {Array.from({ length: tileCount }).map((_, index) => (
                    <Skeleton
                        borderRadius={SKELETON_RADIUS}
                        enableAnimation
                        height="4.25rem"
                        key={index}
                    />
                ))}
            </div>
        </div>
    );
});

GenreGridSkeleton.displayName = 'GenreGridSkeleton';
