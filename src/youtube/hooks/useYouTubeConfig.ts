import { useEffect, useState } from 'react';

import {
    type YouTubeWebConfig,
    getCachedYouTubeConfig,
    hasYouTubeConfigLoaded,
    loadYouTubeConfig,
    subscribeYouTubeConfig
} from '../config';

/**
 * Subscribes a React component to the cached/loaded YouTube web configuration and load completion flag.
 */
export function useYouTubeConfigStatus(): { config: YouTubeWebConfig; loaded: boolean } {
    const [ config, setConfig ] = useState<YouTubeWebConfig>(() => getCachedYouTubeConfig());
    const [ loaded, setLoaded ] = useState<boolean>(() => hasYouTubeConfigLoaded());

    useEffect(() => {
        let active = true;
        setConfig(getCachedYouTubeConfig());
        setLoaded(hasYouTubeConfigLoaded());

        const unsubscribe = subscribeYouTubeConfig((nextConfig) => {
            if (active) {
                setConfig(nextConfig);
                setLoaded(hasYouTubeConfigLoaded());
            }
        });

        void loadYouTubeConfig().then((resolved) => {
            if (active) {
                setConfig(resolved);
                setLoaded(hasYouTubeConfigLoaded());
            }
        });

        return () => {
            active = false;
            unsubscribe();
        };
    }, []);

    return { config, loaded };
}

/**
 * Subscribes a React component to the cached and dynamically loaded YouTube web configuration.
 */
export function useYouTubeConfig(): YouTubeWebConfig {
    return useYouTubeConfigStatus().config;
}

export default useYouTubeConfig;
