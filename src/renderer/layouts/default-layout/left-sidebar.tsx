import clsx from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { useRef } from 'react';

import styles from './left-sidebar.module.css';

import { ResizeHandle } from '/@/renderer/features/shared/components/resize-handle';
import { CollapsedSidebar } from '/@/renderer/features/sidebar/components/collapsed-sidebar';
import { Sidebar, SidebarImage } from '/@/renderer/features/sidebar/components/sidebar';
import { useAppStore, useSidebarImageEnabled } from '/@/renderer/store';

const SIDEBAR_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface LeftSidebarProps {
    collapsed?: boolean;
    isResizing: boolean;
    startResizing: (direction: 'left' | 'right', mouseEvent?: MouseEvent) => void;
}

export const LeftSidebar = ({
    collapsed: collapsedProp,
    isResizing,
    startResizing,
}: LeftSidebarProps) => {
    const sidebarRef = useRef<HTMLDivElement | null>(null);
    const storeCollapsed = useAppStore((state) => state.sidebar.collapsed);
    const collapsed = collapsedProp ?? storeCollapsed;
    const sidebarImageEnabled = useSidebarImageEnabled();
    const sidebarImageShown = useAppStore((state) => state.sidebar.image);
    const showImage = sidebarImageEnabled && sidebarImageShown;

    return (
        <aside
            className={clsx(styles.container, {
                [styles.containerCollapsed]: collapsed,
                [styles.containerResizing]: isResizing,
            })}
            id="sidebar"
        >
            <ResizeHandle
                isResizing={isResizing}
                onMouseDown={(e) => {
                    e.preventDefault();
                    startResizing('left');
                }}
                placement="right"
                ref={sidebarRef}
            />
            <div
                className={clsx(styles.viewport, {
                    [styles.viewportWithImage]: showImage,
                })}
            >
                <AnimatePresence initial={false} mode="sync">
                    {collapsed ? (
                        <motion.div
                            animate={{ opacity: 1, x: 0 }}
                            className={styles.collapsedLayer}
                            exit={{ opacity: 0, x: -8 }}
                            initial={{ opacity: 0, x: -8 }}
                            key="collapsed-sidebar"
                            transition={{ duration: 0.24, ease: SIDEBAR_EASE }}
                        >
                            <CollapsedSidebar />
                        </motion.div>
                    ) : (
                        <motion.div
                            animate={{ opacity: 1, x: 0 }}
                            className={styles.expandedLayer}
                            exit={{ opacity: 0, x: -12 }}
                            initial={{ opacity: 0, x: -12 }}
                            key="expanded-sidebar"
                            transition={{ duration: 0.24, ease: SIDEBAR_EASE }}
                        >
                            <Sidebar />
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
            <div
                className={clsx(styles.dockedImageSlot, {
                    [styles.dockedImageSlotExpanded]: !collapsed && showImage,
                })}
            >
                <AnimatePresence initial={false}>
                    {showImage && <SidebarImage isFloating={collapsed} />}
                </AnimatePresence>
            </div>
        </aside>
    );
};
