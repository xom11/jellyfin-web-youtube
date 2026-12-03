import React, { type FC, useCallback } from 'react';
import {
    Link,
    URLSearchParamsInit,
    createSearchParams,
    useLocation,
    useSearchParams
} from 'react-router-dom';
import SearchIcon from '@mui/icons-material/Search';
import IconButton from '@mui/material/IconButton';
import type { Theme } from '@mui/material/styles';
import Tooltip from '@mui/material/Tooltip';
import useMediaQuery from '@mui/material/useMediaQuery';
import classNames from 'classnames';
import globalize from 'lib/globalize';

const getUrlParams = (searchParams: URLSearchParams) => {
    const parentId =
        searchParams.get('parentId') || searchParams.get('topParentId');
    const collectionType = searchParams.get('collectionType');
    const params: URLSearchParamsInit = {};

    if (parentId) {
        params.parentId = parentId;
    }

    if (collectionType) {
        params.collectionType = collectionType;
    }
    return params;
};

const SearchButton: FC = () => {
    const location = useLocation();
    const [searchParams] = useSearchParams();
    const isWideViewport = useMediaQuery((t: Theme) => t.breakpoints.up('sm'));

    const isSearchPath = location.pathname === '/search';
    const search = createSearchParams(getUrlParams(searchParams));
    const searchLabel = globalize.translate('Search');
    const createSearchLink = {
        pathname: '/search',
        search: search ? `?${search}` : undefined
    };

    const handlePillClick = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
        if (isSearchPath) {
            event.preventDefault();
            const searchInput = document.getElementById('searchTextInput') as HTMLInputElement | null;
            searchInput?.focus();
        }
    }, [ isSearchPath ]);

    if (!isWideViewport) {
        return (
            <Tooltip title={searchLabel}>
                <IconButton
                    size='large'
                    aria-label={searchLabel}
                    color='inherit'
                    component={Link}
                    disabled={isSearchPath}
                    to={createSearchLink}
                    className='yt-search-icon-btn'
                >
                    <SearchIcon />
                </IconButton>
            </Tooltip>
        );
    }

    return (
        <Tooltip title={searchLabel}>
            <Link
                to={createSearchLink}
                aria-label={searchLabel}
                aria-current={isSearchPath ? 'page' : undefined}
                onClick={handlePillClick}
                className={classNames('yt-search-pill', { 'is-active': isSearchPath })}
            >
                <span className='yt-search-pill-text'>{searchLabel}</span>
                <span className='yt-search-pill-btn' aria-hidden='true'>
                    <SearchIcon fontSize='small' />
                </span>
            </Link>
        </Tooltip>
    );
};

export default SearchButton;
