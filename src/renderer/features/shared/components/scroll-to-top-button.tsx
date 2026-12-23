import type { RefObject } from 'react';

import { useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';

import styles from './scroll-to-top-button.module.css';

import { ActionIcon } from '/@/shared/components/action-icon/action-icon';

export interface ScrollToTopButtonProps {
    /**
     * Ref to the scrollable element. When omitted, the listener
     * attaches to `window` and uses `document.scrollingElement` as
     * the scroll target. Passing a ref is preferred when the layout
     * scrolls inside a nested container (the default Feishin layout
     * does — see `MainContent`).
     */
    targetRef?: RefObject<HTMLElement | null>;
    /** Threshold in pixels before the button appears. Default 400. */
    threshold?: number;
}

/**
 * Floating action button that appears in the bottom-right corner of
 * the content column once the user has scrolled past `threshold` pixels.
 * Clicking smooth-scrolls the target back to the top.
 *
 * The listener uses capture-phase scroll on the target element so it
 * also picks up scrolls from descendant scrollable containers (e.g.
 * react-window's virtualised list outer ref, which scrolls inside
 * the main content body but not the body itself).
 */
export const ScrollToTopButton = ({ targetRef, threshold = 400 }: ScrollToTopButtonProps) => {
    const { t } = useTranslation();
    const { pathname } = useLocation();
    // The element that is scrolled past the threshold, if any.
    const [scroller, setScroller] = useState<Element | null>(null);

    // The button outlives routes, and unmounting a scrolled list fires no scroll event.
    useLayoutEffect(() => {
        setScroller(null);
    }, [pathname]);

    // A tab or view switch can replace the list on the same path. Removing an
    // element resizes it, which this catches.
    useEffect(() => {
        if (!scroller) return;
        const observer = new ResizeObserver(() => {
            if (!scroller.isConnected || scroller.scrollTop <= threshold) setScroller(null);
        });
        observer.observe(scroller);
        return () => observer.disconnect();
    }, [scroller, threshold]);

    useEffect(() => {
        const ownerElement = targetRef?.current ?? null;

        // Only the element that scrolled is read: walking the page here forces
        // a layout per event and drops frames on long lists.
        const onScroll = (event: Event) => {
            const el = event.target instanceof Element ? event.target : document.scrollingElement;
            if (!el) return;
            if (el.scrollTop > threshold) {
                setScroller(el);
                return;
            }
            // Carousels and other small scrollers must not hide the button while
            // the tracked list is still on screen.
            setScroller((prev) => (prev !== el && prev?.isConnected ? prev : null));
        };

        const listenerTarget: EventTarget = ownerElement ?? window;
        // Capture-phase listener so scroll events from nested
        // overflow containers fire here too — scroll events don't
        // bubble, but they DO traverse the capture phase.
        listenerTarget.addEventListener('scroll', onScroll, {
            capture: true,
            passive: true,
        });
        return () => {
            listenerTarget.removeEventListener('scroll', onScroll, { capture: true });
        };
    }, [targetRef, threshold]);

    if (!scroller) return null;

    const handleClick = () => {
        const ownerElement = targetRef?.current ?? null;
        const candidates: HTMLElement[] = [];
        if (ownerElement) candidates.push(ownerElement);
        if (ownerElement) {
            // Add any descendant that's actively scrolled; reset all
            // of them so virtualised lists also return to the top.
            ownerElement.querySelectorAll<HTMLElement>('*').forEach((el) => {
                if (el.scrollTop > 0) {
                    candidates.push(el);
                }
            });
        }
        if (candidates.length === 0) {
            const root = document.scrollingElement ?? document.documentElement;
            (root as HTMLElement).scrollTo({ behavior: 'smooth', top: 0 });
            return;
        }
        for (const el of candidates) {
            el.scrollTo({ behavior: 'smooth', top: 0 });
        }
    };

    return (
        <div className={styles.anchor}>
            <ActionIcon
                aria-label={t('common.scrollToTop', { defaultValue: 'Scroll to top' })}
                className={styles.fab}
                icon="arrowUp"
                iconProps={{ size: 'lg' }}
                onClick={handleClick}
                radius="xl"
                size="lg"
                variant="filled"
            />
        </div>
    );
};
