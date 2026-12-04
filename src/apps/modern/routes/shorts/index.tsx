import React, { type FC } from 'react';

import Page from 'components/Page';
import ShortsPage from 'youtube/components/ShortsPage';
import { useYouTubeConfig } from 'youtube/hooks/useYouTubeConfig';

const ShortsRoute: FC = () => {
    const config = useYouTubeConfig();
    const title = config.shorts?.label || 'Shorts';

    return (
        <Page
            id='shortsPage'
            className='mainAnimatedPage libraryPage allLibraryPage'
            isBackButtonEnabled={false}
            title={title}
        >
            <ShortsPage />
        </Page>
    );
};

export default ShortsRoute;
