import React, { useEffect } from 'react';
import { Outlet } from 'react-router-dom';

import AppBody from 'components/AppBody';
import CustomCss from 'components/CustomCss';
import ThemeCss from 'components/ThemeCss';
import { useYouTubeConfig } from 'youtube/hooks/useYouTubeConfig';
import 'youtube/theme/youtube.scss';

export default function AppLayout() {
    const ytConfig = useYouTubeConfig();

    useEffect(() => {
        const appTitle = ytConfig.branding?.appTitle;
        if (appTitle && (document.title === 'Jellyfin' || document.title === '')) {
            document.title = appTitle;
        }
    }, [ ytConfig.branding?.appTitle ]);

    useEffect(() => {
        document.body.classList.add('yt-legacy-shell');
        return () => {
            document.body.classList.remove('yt-legacy-shell');
        };
    }, []);

    return (
        <>
            <AppBody>
                <Outlet />
            </AppBody>
            <ThemeCss />
            <CustomCss />
        </>
    );
}
