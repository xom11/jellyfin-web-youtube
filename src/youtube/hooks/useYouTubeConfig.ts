import { useEffect, useState } from 'react';

import {
    type YouTubeWebConfig,
    getCachedYouTubeConfig,
    loadYouTubeConfig,
    subscribeYouTubeConfig
} from '../config';

/**
 * Subscribes a React component to the cached and dynamically loaded YouTube web configuration.
 */
export function useYouTubeConfig(): YouTubeWebConfig {
    const [ config, setConfig ] = useState<YouTubeWebConfig>(() => getCachedYouTubeConfig());

    useEffect(() => {
        setConfig(getCachedYouTubeConfig());
        const unsubscribe = subscribeYouTubeConfig(setConfig);
        void loadYouTubeConfig();

        return unsubscribe;
    }, []);

    return config;
}

export default useYouTubeConfig;
