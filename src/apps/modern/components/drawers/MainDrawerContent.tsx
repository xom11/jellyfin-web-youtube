import Favorite from '@mui/icons-material/Favorite';
import Home from '@mui/icons-material/Home';
import Divider from '@mui/material/Divider';
import Icon from '@mui/material/Icon';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import ListSubheader from '@mui/material/ListSubheader';
import React, { useMemo } from 'react';
import { useLocation } from 'react-router-dom';

import ListItemLink from 'components/ListItemLink';
import { appRouter } from 'components/router/appRouter';
import { useUserViews } from 'hooks/api/useUserViews';
import { useApi } from 'hooks/useApi';
import { useWebConfig } from 'hooks/useWebConfig';
import globalize from 'lib/globalize';
import LibraryBrandIcon from 'youtube/components/LibraryBrandIcon';
import { ShortFormatNavIcon } from 'youtube/components/ShortsGlyph';
import { useYouTubeConfigStatus } from 'youtube/hooks/useYouTubeConfig';
import { isLibraryHidden, resolveLibraryAppearance } from 'youtube/utils/configMatcher';

import DrawerHeaderLink from './DrawerHeaderLink';

const MainDrawerContent = () => {
    const { user } = useApi();
    const location = useLocation();
    const { data: userViewsData } = useUserViews({ userId: user?.Id });
    const webConfig = useWebConfig();
    const { config: ytConfig, loaded: isYtConfigLoaded } = useYouTubeConfigStatus();

    const userViewEntries = useMemo(() => {
        const rawViews = userViewsData?.Items || [];
        return rawViews
            .filter(view => !isLibraryHidden(view.Id, ytConfig))
            .map((view, idx) => ({
                view,
                appearance: resolveLibraryAppearance(view, ytConfig, idx),
                idx
            }))
            .sort((a, b) => (a.appearance.order !== b.appearance.order ? a.appearance.order - b.appearance.order : a.idx - b.idx));
    }, [ userViewsData, ytConfig ]);

    const isHomeSelected = location.pathname === '/home' && (!location.search || location.search === '?tab=0');
    const isShortsEnabled = isYtConfigLoaded && ytConfig.shorts?.enabled !== false && ytConfig.shorts?.showInNav !== false;
    const isShortsSelected = location.pathname === '/shorts';
    const shortsLabel = ytConfig.shorts?.label || 'Shorts';
    const shortIcon = ytConfig.shorts?.icon;
    const shortIconColor = shortIcon === 'facebook-reels' ? '#1877f2' : '#ff0033';

    return (
        <>
            {/* MAIN LINKS */}
            <List sx={{ paddingTop: 0 }}>
                <ListItem disablePadding>
                    <DrawerHeaderLink />
                </ListItem>
                <ListItem disablePadding>
                    <ListItemLink to='/home' selected={isHomeSelected}>
                        <ListItemIcon>
                            <Home />
                        </ListItemIcon>
                        <ListItemText primary={globalize.translate('Home')} />
                    </ListItemLink>
                </ListItem>
                {isShortsEnabled && (
                    <ListItem disablePadding>
                        <ListItemLink to='/shorts' selected={isShortsSelected}>
                            <ListItemIcon>
                                <span className='jf-lib-icon-glyph' style={{ color: shortIconColor }}>
                                    <ShortFormatNavIcon size={20} icon={shortIcon} />
                                </span>
                            </ListItemIcon>
                            <ListItemText primary={shortsLabel} />
                        </ListItemLink>
                    </ListItem>
                )}
                <ListItem disablePadding>
                    <ListItemLink to='/home?tab=1'>
                        <ListItemIcon>
                            <Favorite />
                        </ListItemIcon>
                        <ListItemText primary={globalize.translate('Favorites')} />
                    </ListItemLink>
                </ListItem>
            </List>

            {/* CUSTOM LINKS */}
            {(!!webConfig.menuLinks && webConfig.menuLinks.length > 0) && (
                <>
                    <Divider />
                    <List>
                        {webConfig.menuLinks.map(menuLink => (
                            <ListItem
                                key={`${menuLink.name}_${menuLink.url}`}
                                disablePadding
                            >
                                <ListItemButton
                                    component='a'
                                    href={menuLink.url}
                                    target='_blank'
                                    rel='noopener noreferrer'
                                >
                                    <ListItemIcon>
                                        <Icon>{menuLink.icon ?? 'link'}</Icon>
                                    </ListItemIcon>
                                    <ListItemText primary={menuLink.name} />
                                </ListItemButton>
                            </ListItem>
                        ))}
                    </List>
                </>
            )}

            {/* LIBRARY LINKS */}
            {userViewEntries.length > 0 && (
                <>
                    <Divider />
                    <List
                        aria-labelledby='libraries-subheader'
                        subheader={
                            <ListSubheader component='div' id='libraries-subheader'>
                                {globalize.translate('HeaderLibraries')}
                            </ListSubheader>
                        }
                    >
                        {userViewEntries.map(({ view, appearance }) => (
                            <ListItem key={view.Id} disablePadding>
                                <ListItemLink
                                    to={appRouter.getRouteUrl(view, { context: view.CollectionType }).substring(1)}
                                >
                                    <ListItemIcon>
                                        <LibraryBrandIcon item={view} appearance={appearance} />
                                    </ListItemIcon>
                                    <ListItemText primary={view.Name} />
                                </ListItemLink>
                            </ListItem>
                        ))}
                    </List>
                </>
            )}
        </>
    );
};

export default MainDrawerContent;
