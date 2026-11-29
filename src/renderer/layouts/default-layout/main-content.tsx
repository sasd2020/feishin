import clsx from 'clsx';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { lazy, ReactNode, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useOutlet } from 'react-router';
import { shallow } from 'zustand/shallow';

import styles from './main-content.module.css';

import { ExpandedListContainer } from '/@/renderer/components/item-list/expanded-list-container';
import { ExpandedListItem } from '/@/renderer/components/item-list/expanded-list-item';
import { useSidebarPanels } from '/@/renderer/features/now-playing/components/sidebar-play-queue';
import { FullScreenOverlay } from '/@/renderer/layouts/default-layout/full-screen-overlay';
import { FullScreenVisualizerOverlay } from '/@/renderer/layouts/default-layout/full-screen-visualizer-overlay';
import { JapandiPondBackdrop } from '/@/renderer/layouts/default-layout/japandi-pond-backdrop';
import { LeftSidebar } from '/@/renderer/layouts/default-layout/left-sidebar';
import { RightSidebar } from '/@/renderer/layouts/default-layout/right-sidebar';
import {
    useAppStore,
    useAppStoreActions,
    useGlobalExpanded,
    useSideQueueLayout,
    useSideQueueType,
} from '/@/renderer/store';
import { constrainRightSidebarWidth, constrainSidebarWidth } from '/@/renderer/utils';
import { Spinner } from '/@/shared/components/spinner/spinner';

const JapandiHd2dParticles = lazy(() =>
    import('/@/renderer/layouts/default-layout/japandi-hd2d-particles').then((module) => ({
        default: module.JapandiHd2dParticles,
    })),
);

const MINIMUM_SIDEBAR_WIDTH = 260;

export const MainContent = ({ shell }: { shell?: boolean }) => {
    const { collapsed, leftWidth, rightExpanded, rightHeight, rightWidth } = useAppStore(
        (state) => ({
            collapsed: state.sidebar.collapsed,
            leftWidth: state.sidebar.leftWidth,
            rightExpanded: state.sidebar.rightExpanded,
            rightHeight: state.sidebar.rightHeight,
            rightWidth: state.sidebar.rightWidth,
        }),
        shallow,
    );
    const { setSideBar } = useAppStoreActions();
    const sideQueueType = useSideQueueType();
    const sideQueueLayout = useSideQueueLayout();
    // Keep in sync with RightSidebar: hide the grid column when no sidebar panels are visible
    const sidebarPanels = useSidebarPanels();
    const rightSidebarVisible =
        rightExpanded && sideQueueType === 'sideQueue' && sidebarPanels.length > 0;
    const [isResizing, setIsResizing] = useState(false);
    const [isResizingRight, setIsResizingRight] = useState(false);
    const [isReflowing, setIsReflowing] = useState(false);
    const prevCollapsedRef = useRef(collapsed);
    const isResizingRef = useRef(false);

    useEffect(() => {
        isResizingRef.current = isResizing;
    }, [isResizing]);

    // Immediately slide sidebar on click while swiftly dissolving the content grid, then bloom back once settled
    useEffect(() => {
        if (prevCollapsedRef.current === collapsed) {
            return undefined;
        }
        prevCollapsedRef.current = collapsed;

        if (isResizingRef.current) {
            setIsReflowing(false);
            return undefined;
        }

        setIsReflowing(true);
        const revealTimer = window.setTimeout(() => {
            setIsReflowing(false);
        }, 420);

        return () => {
            window.clearTimeout(revealTimer);
        };
    }, [collapsed]);

    const rightSidebarRef = useRef<HTMLDivElement | null>(null);
    const mainContentRef = useRef<HTMLDivElement | null>(null);
    const initialRightWidthRef = useRef<string>(rightWidth);
    const initialRightHeightRef = useRef<string>(rightHeight);
    const initialMouseXRef = useRef<number>(0);
    const initialMouseYRef = useRef<number>(0);
    const wasCollapsedDuringDragRef = useRef<boolean>(false);

    useEffect(() => {
        if (mainContentRef.current && !isResizing && !isResizingRight) {
            mainContentRef.current.style.setProperty('--sidebar-width', leftWidth);
            mainContentRef.current.style.setProperty('--right-sidebar-width', rightWidth);
            mainContentRef.current.style.setProperty('--right-sidebar-height', rightHeight);
            initialRightWidthRef.current = rightWidth;
            initialRightHeightRef.current = rightHeight;
        }
    }, [leftWidth, rightWidth, rightHeight, isResizing, isResizingRight]);

    const startResizing = useCallback(
        (position: 'left' | 'right' | 'top', mouseEvent?: MouseEvent) => {
            if (position === 'left') {
                setIsResizing(true);
                wasCollapsedDuringDragRef.current = false;
            } else {
                setIsResizingRight(true);
                if (mainContentRef.current && rightSidebarRef.current && mouseEvent) {
                    if (position === 'top') {
                        const currentHeight =
                            mainContentRef.current.style.getPropertyValue('--right-sidebar-height');
                        if (currentHeight) {
                            initialRightHeightRef.current = currentHeight;
                        } else {
                            initialRightHeightRef.current = rightHeight;
                        }
                        initialMouseYRef.current = mouseEvent.clientY;
                    } else {
                        const currentWidth =
                            mainContentRef.current.style.getPropertyValue('--right-sidebar-width');
                        if (currentWidth) {
                            initialRightWidthRef.current = currentWidth;
                        } else {
                            initialRightWidthRef.current = rightWidth;
                        }
                        initialMouseXRef.current = mouseEvent.clientX;
                    }
                } else {
                    if (position === 'top') {
                        initialRightHeightRef.current = rightHeight;
                    } else {
                        initialRightWidthRef.current = rightWidth;
                    }
                }
            }
        },
        [rightHeight, rightWidth],
    );

    const stopResizing = useCallback(() => {
        if (isResizing && mainContentRef.current) {
            if (!wasCollapsedDuringDragRef.current) {
                const finalWidth = mainContentRef.current.style.getPropertyValue('--sidebar-width');
                if (finalWidth) {
                    setSideBar({ collapsed: false, leftWidth: finalWidth });
                }
            }
            setIsResizing(false);
            wasCollapsedDuringDragRef.current = false;
        } else if (isResizingRight && mainContentRef.current) {
            if (sideQueueLayout === 'vertical') {
                const finalHeight =
                    mainContentRef.current.style.getPropertyValue('--right-sidebar-height');
                if (finalHeight) {
                    setSideBar({ rightHeight: finalHeight });
                }
            } else {
                const finalWidth =
                    mainContentRef.current.style.getPropertyValue('--right-sidebar-width');
                if (finalWidth) {
                    setSideBar({ rightWidth: finalWidth });
                }
            }
            setIsResizingRight(false);
        }
    }, [isResizing, isResizingRight, setSideBar, sideQueueLayout]);

    const resize = useCallback(
        (mouseMoveEvent: any) => {
            if (!mainContentRef.current) return;

            if (isResizing) {
                const width = mouseMoveEvent.clientX;
                const constrainedWidthValue = constrainSidebarWidth(width);
                const constrainedWidth = `${constrainedWidthValue}px`;

                if (width < MINIMUM_SIDEBAR_WIDTH - 100) {
                    if (!wasCollapsedDuringDragRef.current) {
                        wasCollapsedDuringDragRef.current = true;
                        setSideBar({ collapsed: true });
                    }
                } else {
                    if (wasCollapsedDuringDragRef.current) {
                        wasCollapsedDuringDragRef.current = false;
                        setSideBar({ collapsed: false });
                    }
                    mainContentRef.current.style.setProperty('--sidebar-width', constrainedWidth);
                }
            } else if (isResizingRight) {
                if (sideQueueLayout === 'vertical') {
                    const initialHeight = Number(initialRightHeightRef.current.split('px')[0]);
                    const initialMouseY = initialMouseYRef.current;
                    const deltaY = mouseMoveEvent.clientY - initialMouseY;
                    const containerHeight = mainContentRef.current.clientHeight;
                    const minHeight = 220;
                    const maxHeight = Math.max(minHeight, containerHeight - 200);
                    const newHeight = initialHeight - deltaY;
                    const clampedHeight = Math.min(Math.max(newHeight, minHeight), maxHeight);
                    mainContentRef.current.style.setProperty(
                        '--right-sidebar-height',
                        `${clampedHeight}px`,
                    );
                } else {
                    const initialWidth = Number(initialRightWidthRef.current.split('px')[0]);
                    const initialMouseX = initialMouseXRef.current;
                    const deltaX = mouseMoveEvent.clientX - initialMouseX;
                    const newWidth = initialWidth - deltaX;
                    const width = `${constrainRightSidebarWidth(newWidth)}px`;
                    mainContentRef.current.style.setProperty('--right-sidebar-width', width);
                }
            }
        },
        [isResizing, isResizingRight, setSideBar, sideQueueLayout],
    );

    useEffect(() => {
        if (!isResizing && !isResizingRight) {
            return;
        }

        window.addEventListener('mousemove', resize);
        window.addEventListener('mouseup', stopResizing);

        return () => {
            window.removeEventListener('mousemove', resize);
            window.removeEventListener('mouseup', stopResizing);
        };
    }, [isResizing, isResizingRight, resize, stopResizing]);

    return (
        <motion.div
            className={clsx(styles.mainContentContainer, {
                [styles.rightExpanded]: rightSidebarVisible,
                [styles.shell]: shell,
                [styles.sidebarCollapsed]: collapsed,
                [styles.sidebarExpanded]: !collapsed,
                [styles.verticalLayout]: rightSidebarVisible && sideQueueLayout === 'vertical',
            })}
            id="main-content"
            ref={mainContentRef}
        >
            <JapandiPondBackdrop />
            <Suspense fallback={null}>
                <JapandiHd2dParticles plane="back" />
            </Suspense>
            {!shell && (
                <>
                    <FullScreenVisualizerOverlay />
                    <FullScreenOverlay />
                    <LeftSidebar
                        collapsed={collapsed}
                        isResizing={isResizing}
                        startResizing={startResizing}
                    />
                    <RightSidebar
                        isResizing={isResizingRight}
                        ref={rightSidebarRef}
                        startResizing={startResizing}
                    />
                </>
            )}
            <MainContentBody isReflowing={isReflowing} />
            <Suspense fallback={null}>
                <JapandiHd2dParticles plane="front" />
            </Suspense>
        </motion.div>
    );
};

function GlobalExpandedPanel() {
    const globalExpanded = useGlobalExpanded();

    if (!globalExpanded) return null;

    return (
        <ExpandedListContainer>
            <ExpandedListItem item={globalExpanded.item} itemType={globalExpanded.itemType} />
        </ExpandedListContainer>
    );
}

const ROUTE_EXIT_VARIANTS = {
    exit: {
        filter: 'blur(18px)',
        opacity: 0,
        scale: 0.988,
        transition: {
            duration: 0.24,
            ease: [0.4, 0, 0.2, 1] as const,
        },
        y: 6,
    },
    visible: {
        filter: 'blur(0px)',
        opacity: 1,
        scale: 1,
        transitionEnd: {
            filter: 'none',
            transform: 'none',
        },
        y: 0,
    },
};

const ROUTE_REVEAL_VARIANTS = {
    hidden: {
        filter: 'blur(18px)',
        opacity: 0,
        scale: 0.986,
        y: 8,
    },
    visible: {
        filter: 'blur(0px)',
        opacity: 1,
        scale: 1,
        transition: {
            duration: 0.48,
            ease: [0.22, 1, 0.36, 1] as const,
        },
        transitionEnd: {
            filter: 'none',
            transform: 'none',
        },
        y: 0,
    },
};

function DelayedSpinner() {
    const [show, setShow] = useState(false);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setShow(true);
        }, 350);
        return () => window.clearTimeout(timer);
    }, []);

    return show ? <Spinner container /> : null;
}

function MainContentBody({ isReflowing }: { isReflowing?: boolean }) {
    const location = useLocation();
    const outlet = useOutlet();

    return (
        <div className={styles.mainContentBody}>
            <div
                className={clsx(styles.mainContentBodyScroll, {
                    [styles.mainContentBodyScrollReflowing]: isReflowing,
                })}
            >
                <AnimatePresence initial={false} mode="wait">
                    <motion.div
                        animate="visible"
                        className={styles.routeTransition}
                        exit="exit"
                        initial="visible"
                        key={location.pathname}
                        variants={ROUTE_EXIT_VARIANTS}
                    >
                        <Suspense fallback={<DelayedSpinner />}>
                            <RouteOutlet outlet={outlet} />
                        </Suspense>
                    </motion.div>
                </AnimatePresence>
            </div>
            <GlobalExpandedPanel />
        </div>
    );
}

function RouteOutlet({ outlet }: { outlet: ReactNode }) {
    const isPresent = useIsPresent();
    const frozenRef = useRef<ReactNode>(outlet);

    if (isPresent) {
        frozenRef.current = outlet;
    }

    return <RouteReveal>{frozenRef.current}</RouteReveal>;
}

function RouteReveal({ children }: { children: ReactNode }) {
    const [ready, setReady] = useState(false);

    useEffect(() => {
        let raf1 = 0;
        let raf2 = 0;
        // Wait 2 paint frames after Suspense resolves so layout & cached covers are committed before blooming
        raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => {
                setReady(true);
            });
        });

        return () => {
            cancelAnimationFrame(raf1);
            cancelAnimationFrame(raf2);
        };
    }, []);

    return (
        <motion.div
            animate={ready ? 'visible' : 'hidden'}
            className={styles.routeReveal}
            initial="hidden"
            variants={ROUTE_REVEAL_VARIANTS}
        >
            {children}
        </motion.div>
    );
}
