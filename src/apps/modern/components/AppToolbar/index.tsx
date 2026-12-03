import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import React, { type FC } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { appRouter, PUBLIC_PATHS } from 'components/router/appRouter';
import BaseToolbar from 'components/toolbar/AppToolbar';
import { useYouTubeConfig } from 'youtube/hooks/useYouTubeConfig';

import RemotePlayButton from './RemotePlayButton';
import SyncPlayButton from './SyncPlayButton';
import SearchButton from './SearchButton';
import UserViewNav from './userViews/UserViewNav';

interface AppToolbarProps {
    isDrawerAvailable: boolean
    isDrawerOpen: boolean
    onDrawerButtonClick: (event: React.MouseEvent<HTMLElement>) => void
}

const AppToolbar: FC<AppToolbarProps> = ({
    isDrawerAvailable,
    isDrawerOpen,
    onDrawerButtonClick
}) => {
    const location = useLocation();
    const config = useYouTubeConfig();

    // The video osd does not show the standard toolbar
    if (location.pathname === '/video') return null;

    // Only show the back button in apps when appropriate
    const isBackButtonAvailable = Boolean(window.NativeShell && appRouter.canGoBack(location.pathname));

    // Check if the current path is a public path to hide user content
    const isPublicPath = PUBLIC_PATHS.indexOf(location.pathname) !== -1;

    const brandTitle = config.branding?.appTitle || 'Jellyfin';
    const brandShortTitle = config.branding?.shortTitle || brandTitle;

    return (
        <BaseToolbar
            buttons={!isPublicPath && (
                <Box className='yt-toolbar-actions'>
                    <Box className='yt-toolbar-search-slot'>
                        <SearchButton />
                    </Box>
                    <Box className='yt-toolbar-utility-buttons'>
                        <SyncPlayButton />
                        <RemotePlayButton />
                    </Box>
                </Box>
            )}
            isDrawerAvailable={isDrawerAvailable}
            isDrawerOpen={isDrawerOpen}
            onDrawerButtonClick={onDrawerButtonClick}
            isBackButtonAvailable={isBackButtonAvailable}
            isUserMenuAvailable={!isPublicPath}
            className='padded-left padded-right yt-app-toolbar'
        >
            <Stack
                direction='row'
                spacing={1}
                alignItems='center'
                className='yt-toolbar-left'
            >
                <Link
                    to='/home'
                    className='yt-brand-logo'
                    aria-label={brandTitle}
                >
                    <span className='yt-brand-badge' aria-hidden='true'>
                        <svg viewBox='0 0 24 24' width='16' height='16' focusable='false'>
                            <path d='M8 5v14l11-7z' fill='currentColor' />
                        </svg>
                    </span>
                    <span className='yt-brand-title'>{brandTitle}</span>
                    {brandShortTitle !== brandTitle && (
                        <span className='yt-brand-title-short'>{brandShortTitle}</span>
                    )}
                </Link>

                {!isDrawerAvailable && !isPublicPath && (
                    <Box className='yt-toolbar-nav'>
                        <UserViewNav />
                    </Box>
                )}
            </Stack>
        </BaseToolbar>
    );
};

export default AppToolbar;
