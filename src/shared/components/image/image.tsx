import clsx from 'clsx';
import {
    ForwardedRef,
    forwardRef,
    HTMLAttributes,
    type ImgHTMLAttributes,
    memo,
    ReactNode,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';

import styles from './image.module.css';
import { hasSharedThumbnailUrl, useNativeImage } from './use-native-image';

import { AppIcon, Icon } from '/@/shared/components/icon/icon';
import { Skeleton } from '/@/shared/components/skeleton/skeleton';
import { useDebouncedValue } from '/@/shared/hooks/use-debounced-value';
import { useInViewport } from '/@/shared/hooks/use-in-viewport';
import { ImageRequest } from '/@/shared/types/domain-types';

// Bounded, insertion-order LRU of cacheKeys we've already loaded this
// session. Used only to suppress the load animation for already-seen
// images, so eviction is harmless (a stale cover merely re-animates
// once). Capped so a long session over a large library doesn't let the
// set grow without bound for the life of the renderer.
const MAX_LOADED_IMAGE_CACHE_KEYS = 2000;
const loadedImageCacheKeysMap = new Map<string, true>();

const loadedImageCacheKeys = {
    add(key: string): void {
        // Refresh recency on a repeat hit so frequently-seen covers
        // aren't evicted ahead of one-off ones.
        if (loadedImageCacheKeysMap.has(key)) {
            loadedImageCacheKeysMap.delete(key);
        } else if (loadedImageCacheKeysMap.size >= MAX_LOADED_IMAGE_CACHE_KEYS) {
            const oldest = loadedImageCacheKeysMap.keys().next().value;
            if (oldest !== undefined) loadedImageCacheKeysMap.delete(oldest);
        }
        loadedImageCacheKeysMap.set(key, true);
    },
    has(key: string): boolean {
        return loadedImageCacheKeysMap.has(key);
    },
};

export interface ImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
    containerClassName?: string;
    enableAnimation?: boolean;
    enableDebounce?: boolean;
    enableViewport?: boolean;
    fetchPriority?: 'auto' | 'high' | 'low';
    hashUrl?: null | string;
    imageContainerProps?: Omit<ImageContainerProps, 'children'>;
    imageRequest?: ImageRequest;
    includeLoader?: boolean;
    includeUnloader?: boolean;
    isExplicit?: boolean;
    src: string | undefined;
    unloaderIcon?: keyof typeof AppIcon;
}

interface ImageContainerProps extends HTMLAttributes<HTMLDivElement> {
    children: ReactNode;
    hashUrl?: null | string;
    isExplicit?: boolean;
}

interface ImageLoaderProps {
    className?: string;
}

interface ImageUnloaderProps {
    className?: string;
    icon?: keyof typeof AppIcon;
}

export function BaseImage({
    className,
    containerClassName,
    enableAnimation = true,
    enableDebounce = false,
    enableViewport = true,
    fetchPriority = 'low',
    hashUrl,
    imageContainerProps,
    imageRequest,
    includeLoader = true,
    includeUnloader = true,
    isExplicit = false,
    onError,
    onLoad,
    src,
    unloaderIcon = 'emptyImage',
    ...props
}: ImageProps) {
    const viewport = useInViewport();
    const { inViewport, ref } = enableViewport ? viewport : { inViewport: true, ref: undefined };
    const { className: containerPropsClassName, ...restContainerProps } = imageContainerProps || {};

    const rawImageRequest = useMemo(
        () => imageRequest ?? (src ? { cacheKey: src, url: src } : undefined),
        [imageRequest, src],
    );
    const isInSessionCache = Boolean(
        rawImageRequest?.cacheKey && loadedImageCacheKeys.has(rawImageRequest.cacheKey),
    );
    // A cover whose shared blob: URL is ALREADY in memory (bulk-preloaded
    // page, zero-ref grace window) paints synchronously via the peek fast
    // path — the 100ms debounce and the viewport wait would only delay a
    // free paint. Probe without taking a reference.
    const isPeekable = Boolean(
        rawImageRequest?.cacheItemId &&
        hasSharedThumbnailUrl(rawImageRequest.cacheItemId, rawImageRequest.variant),
    );
    // Undefined when unused, or the timer re-renders every cover for nothing.
    const [debouncedImageRequest] = useDebouncedValue(
        enableDebounce ? rawImageRequest : undefined,
        100,
        { waitForInitial: true },
    );
    const effectiveImageRequest =
        isInSessionCache || isPeekable || !enableDebounce ? rawImageRequest : debouncedImageRequest;

    const [hasLoadedInInstance, setHasLoadedInInstance] = useState(false);
    // Local error fallback. Distinct from `nativeImage.isError`, which is
    // tracked inside useNativeImage's fetch path. This catches the rarer
    // case where useNativeImage hands us a `displaySrc` (blob or remote
    // URL) that the browser then fails to decode/load — without this,
    // such items would render the browser's default broken-image icon
    // instead of our themed `<ImageUnloader>`.
    const [hasImgError, setHasImgError] = useState(false);

    useEffect(() => {
        setHasLoadedInInstance(false);
        setHasImgError(false);
    }, [effectiveImageRequest?.cacheKey]);

    const shouldLoadImage = Boolean(
        effectiveImageRequest &&
        (!enableViewport || isInSessionCache || isPeekable || inViewport || hasLoadedInInstance),
    );

    const nativeImage = useNativeImage({
        enabled: shouldLoadImage,
        fetchPriority,
        onFetchError: src
            ? () => {
                  (onError as ((event: undefined) => void) | undefined)?.(undefined);
              }
            : undefined,
        request: effectiveImageRequest,
    });

    // On a cacheKey change this first runs with the PREVIOUS cover's loaded
    // state (useNativeImage resets in its own effect); skip that run so the
    // new key isn't recorded as loaded before it actually is.
    const cacheKey = effectiveImageRequest?.cacheKey;
    const lastCacheKeyRef = useRef(cacheKey);
    useEffect(() => {
        const keyChanged = lastCacheKeyRef.current !== cacheKey;
        lastCacheKeyRef.current = cacheKey;
        if (keyChanged || !nativeImage.isLoaded || !cacheKey) {
            return;
        }

        loadedImageCacheKeys.add(cacheKey);
        setHasLoadedInInstance(true);
    }, [cacheKey, nativeImage.isLoaded, nativeImage.displaySrc]);

    return (
        <ImageContainer
            className={clsx(containerClassName, containerPropsClassName)}
            {...restContainerProps}
            hashUrl={hashUrl}
            isExplicit={isExplicit}
            ref={ref}
        >
            {nativeImage.displaySrc && !hasImgError ? (
                <img
                    // Decorative by default: the item name is always next to it.
                    alt=""
                    className={clsx(styles.image, className, {
                        // The fade-in is a "this just loaded" cue. A cover that
                        // was already in memory (peekable, incl. a cross-variant
                        // sibling) or seen earlier this session paints from the
                        // cache synchronously — fading it in would only ADD a
                        // visible 0.2s delay to a free, instant paint. Animate
                        // ONLY genuinely-new (first network/Dexie) loads.
                        [styles.animated]: enableAnimation && !isPeekable && !isInSessionCache,
                    })}
                    decoding="async"
                    fetchPriority={fetchPriority}
                    onError={(e) => {
                        setHasImgError(true);
                        onError?.(e);
                    }}
                    onLoad={onLoad}
                    src={nativeImage.displaySrc}
                    {...props}
                />
            ) : !src ? (
                <ImageUnloader className={className} icon={unloaderIcon} />
            ) : nativeImage.isError || hasImgError ? (
                includeUnloader ? (
                    <ImageUnloader className={className} icon={unloaderIcon} />
                ) : null
            ) : nativeImage.isNotCached ? (
                // Sync-only: the cover isn't in the local cache and we don't
                // download on demand. Show a distinct "not cached" placeholder
                // (cloud icon) instead of the loading Skeleton — it repaints to
                // the real cover the instant the sweep writes it.
                includeUnloader ? (
                    <ImageUnloader className={className} icon="cache" />
                ) : null
            ) : hashUrl ? null : includeLoader ? (
                <ImageLoader className={className} />
            ) : null}
        </ImageContainer>
    );
}

export const Image = memo(BaseImage);

const ImageContainer = forwardRef(
    (
        { children, className, hashUrl, isExplicit, ...props }: ImageContainerProps,
        ref: ForwardedRef<HTMLDivElement>,
    ) => {
        return (
            <div
                className={clsx(styles.imageContainer, className, {
                    [styles.censored]: isExplicit,
                })}
                ref={ref}
                {...props}
            >
                {hashUrl && (
                    <div
                        aria-hidden
                        className={styles.hash}
                        style={{ backgroundImage: `url(${hashUrl})` }}
                    />
                )}
                {children}
            </div>
        );
    },
);

export function ImageLoader({ className }: ImageLoaderProps) {
    return (
        <Skeleton
            className={clsx(styles.skeleton, styles.loader, className)}
            containerClassName={styles.skeletonContainer}
        />
    );
}

export function ImageUnloader({ className, icon = 'emptyImage' }: ImageUnloaderProps) {
    return (
        <div className={clsx(styles.unloader, className)}>
            <Icon color="default" icon={icon} size="25%" />
        </div>
    );
}
