import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import styles from './action-bar.module.css';

import { useScanStatus } from '/@/renderer/features/shared/hooks/use-scan-status';
import { AppMenu } from '/@/renderer/features/titlebar/components/app-menu';
import { useAppStoreActions, useCommandPalette } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { DropdownMenu } from '/@/shared/components/dropdown-menu/dropdown-menu';
import { Icon } from '/@/shared/components/icon/icon';
import { TextInput } from '/@/shared/components/text-input/text-input';

export const ActionBar = () => {
    const { t } = useTranslation();
    const { open } = useCommandPalette();
    const { isScanning } = useScanStatus();
    const { setSideBar } = useAppStoreActions();

    return (
        <div className={styles.container}>
            <TextInput
                className={styles.searchInput}
                leftSection={<Icon icon="search" />}
                onClick={open}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        open();
                    }
                }}
                placeholder={t('common.search')}
                readOnly
            />
            <div className={styles.actions}>
                <DropdownMenu position="bottom-start">
                    <DropdownMenu.Target>
                        <Button className={styles.actionButton} p="0">
                            <Icon
                                animate={isScanning ? 'spin' : undefined}
                                icon={isScanning ? 'spinner' : 'menu'}
                                size="lg"
                            />
                        </Button>
                    </DropdownMenu.Target>
                    <DropdownMenu.Dropdown>
                        <AppMenu />
                    </DropdownMenu.Dropdown>
                </DropdownMenu>
                <NavigateButtons />
                <Button
                    aria-label={t('page.appMenu.collapseSidebar')}
                    className={styles.actionButton}
                    onClick={() => setSideBar({ collapsed: true })}
                    p="0"
                    tooltip={{
                        label: t('page.appMenu.collapseSidebar'),
                        openDelay: 300,
                        position: 'bottom',
                    }}
                >
                    <Icon icon="panelLeftClose" size="lg" />
                </Button>
            </div>
        </div>
    );
};

const NavigateButtons = () => {
    const navigate = useNavigate();

    return (
        <>
            <Button className={styles.actionButton} onClick={() => navigate(-1)} p="0">
                <Icon icon="arrowLeftS" size="lg" />
            </Button>
            <Button className={styles.actionButton} onClick={() => navigate(1)} p="0">
                <Icon icon="arrowRightS" size="lg" />
            </Button>
        </>
    );
};
