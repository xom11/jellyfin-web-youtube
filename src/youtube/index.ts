import { createElement, useEffect, type FC } from 'react';

import { mountChapterBarController } from './components/ChapterBarController';
import { mountLegacyCardEnhancer } from './components/LegacyCardEnhancer';
import MiniPlayerOverlay from './components/MiniPlayerOverlay';
import { mountShortsWebPlayerController } from './components/ShortsWebPlayerController';
import { mountYouTubePlayerShortcuts } from './components/YouTubePlayerShortcuts';
import { useLiveSync } from './hooks/useLiveSync';
import { useVideoDeepLink } from './hooks/useVideoDeepLink';
import { isNativeAndroidShell } from './utils/platform';
import { migrateDefaultSortPreferences } from './utils/sortMigration';
import './theme/youtube.scss';

let sortMigrationAttempted = false;

export const YouTubeRuntime: FC = () => {
    useVideoDeepLink();
    useLiveSync();

    useEffect(() => {
        if (!sortMigrationAttempted) {
            sortMigrationAttempted = true;
            migrateDefaultSortPreferences();
        }
    }, []);

    useEffect(() => {
        const unmountCards = mountLegacyCardEnhancer();
        const nativeAndroid = isNativeAndroidShell();
        const unmountChapters = nativeAndroid ? undefined : mountChapterBarController();
        const unmountShortcuts = nativeAndroid ? undefined : mountYouTubePlayerShortcuts();
        const unmountShortsPlayer = nativeAndroid ? undefined : mountShortsWebPlayerController();

        return () => {
            unmountCards();
            unmountChapters?.();
            unmountShortcuts?.();
            unmountShortsPlayer?.();
        };
    }, []);

    if (isNativeAndroidShell()) {
        return null;
    }

    return createElement(MiniPlayerOverlay);
};

export default YouTubeRuntime;
