import type { ColorSystemOptions } from '@mui/material/styles';
import merge from 'lodash-es/merge';

import { DEFAULT_COLOR_SCHEME } from '../_base/theme';

/** The default "Dark" color scheme. */
const theme = merge<ColorSystemOptions, ColorSystemOptions, ColorSystemOptions>(
    {},
    DEFAULT_COLOR_SCHEME,
    {
        palette: {
            primary: {
                main: '#3ea6ff',
                dark: '#258be6',
                light: '#69b8ff',
                contrastText: '#0f0f0f'
            },
            secondary: {
                main: '#3ea6ff',
                contrastText: '#0f0f0f'
            },
            background: {
                default: '#0f0f0f',
                paper: '#212121'
            },
            text: {
                primary: '#f1f1f1',
                secondary: '#aaa'
            },
            divider: 'rgba(255, 255, 255, 0.1)',
            action: {
                hover: 'rgba(255, 255, 255, 0.1)',
                focus: 'rgba(255, 255, 255, 0.14)',
                selected: 'rgba(255, 255, 255, 0.14)',
                selectedOpacity: 0.16
            },
            error: {
                main: '#f03'
            },
            AppBar: {
                defaultBg: '#0f0f0f'
            },
            Button: {
                inheritContainedBg: '#272727',
                inheritContainedHoverBg: '#3f3f3f'
            },
            SnackbarContent: {
                bg: '#212121',
                color: '#f1f1f1'
            }
        }
    }
);

export default theme;
