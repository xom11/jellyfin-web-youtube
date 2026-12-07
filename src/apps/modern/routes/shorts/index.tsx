import React, { type FC } from 'react';
import { Navigate } from 'react-router-dom';

import Page from 'components/Page';
import ShortsPage from 'youtube/components/ShortsPage';
import { useYouTubeConfigStatus } from 'youtube/hooks/useYouTubeConfig';

const ShortsRoute: FC = () => {
    const { config, loaded } = useYouTubeConfigStatus();
    const title = config.shorts?.label || 'Shorts';

    if (loaded && config.shorts?.enabled === false) {
        return <Navigate replace to='/home' />;
    }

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
