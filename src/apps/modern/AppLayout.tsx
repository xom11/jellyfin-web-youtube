import React, { StrictMode, useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { type Theme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { Outlet, useLocation } from 'react-router-dom';
import ResizeObserver from 'resize-observer-polyfill';

import AppBody from 'components/AppBody';
import CustomCss from 'components/CustomCss';
import OffsetAppBar from 'components/OffsetAppBar';
import ThemeCss from 'components/ThemeCss';
import { useApi } from 'hooks/useApi';
import { useYouTubeConfig } from 'youtube/hooks/useYouTubeConfig';
import 'youtube/theme/youtube.scss';

import AppToolbar from './components/AppToolbar';
import AppDrawer, { isDrawerPath } from './components/drawers/AppDrawer';
import LibraryToolbar from './features/libraries/components/LibraryToolbar';
import { LibraryProvider } from './features/libraries/hooks/useLibrary';
import { isLibraryPath } from './features/libraries/utils/path';

import './AppOverrides.scss';

export const Component = () => {
    const [ isDrawerActive, setIsDrawerActive ] = useState(false);
    const { user } = useApi();
    const location = useLocation();
    const ytConfig = useYouTubeConfig();

    const isMediumScreen = useMediaQuery((t: Theme) => t.breakpoints.up('md'));
    const isDrawerAvailable = isDrawerPath(location.pathname) && Boolean(user) && !isMediumScreen;
    const isDrawerOpen = isDrawerActive && isDrawerAvailable;

    const onToggleDrawer = useCallback(() => {
        setIsDrawerActive(!isDrawerActive);
    }, [ isDrawerActive, setIsDrawerActive ]);

    useEffect(() => {
        const appTitle = ytConfig.branding?.appTitle;
        if (appTitle && (document.title === 'Jellyfin' || document.title === '')) {
            document.title = appTitle;
        }
    }, [ ytConfig.branding?.appTitle ]);

    useEffect(() => {
        const headerEl = document.querySelector('.yt-offset-app-bar') as HTMLElement | null;
        if (!headerEl) {
            return;
        }

        const updateHeaderHeight = () => {
            const height = Math.ceil(headerEl.getBoundingClientRect().height || 56);
            document.documentElement.style.setProperty('--yt-header-height', `${height}px`);
        };

        updateHeaderHeight();

        const observer = new ResizeObserver(entries => {
            window.requestAnimationFrame(() => {
                for (const entry of entries) {
                    const height = Math.ceil(entry.contentRect.height || 56);
                    document.documentElement.style.setProperty('--yt-header-height', `${height}px`);
                }
            });
        });

        observer.observe(headerEl);
        window.addEventListener('resize', updateHeaderHeight);

        return () => {
            observer.disconnect();
            window.removeEventListener('resize', updateHeaderHeight);
            document.documentElement.style.removeProperty('--yt-header-height');
        };
    }, [ location.pathname ]);

    return (
        <LibraryProvider>
            <Box
                className='yt-app-shell'
                sx={{
                    position: 'relative',
                    display: 'flex',
                    flexDirection: 'column',
                    height: '100%',
                    backgroundColor: 'background.default'
                }}
            >
                <StrictMode>
                    <OffsetAppBar dense className='yt-offset-app-bar'>
                        <AppToolbar
                            isDrawerAvailable={!isMediumScreen && isDrawerAvailable}
                            isDrawerOpen={isDrawerOpen}
                            onDrawerButtonClick={onToggleDrawer}
                        />
                        {isLibraryPath(location.pathname) && <LibraryToolbar />}
                    </OffsetAppBar>

                    {
                        isDrawerAvailable && (
                            <AppDrawer
                                open={isDrawerOpen}
                                onClose={onToggleDrawer}
                                onOpen={onToggleDrawer}
                            />
                        )
                    }
                </StrictMode>

                <Box
                    component='main'
                    sx={{
                        position: 'relative',
                        width: '100%',
                        flexGrow: 1,
                        backgroundColor: 'background.default'
                    }}
                >
                    <AppBody>
                        <Outlet />
                    </AppBody>
                </Box>
            </Box>
            <ThemeCss />
            <CustomCss />
        </LibraryProvider>
    );
};
