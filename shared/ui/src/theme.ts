import { extendTheme } from '@chakra-ui/react';
import { FONT, T } from './tokens';

const theme = extendTheme({
  config: {
    initialColorMode: 'dark',
    useSystemColorMode: false,
  },
  fonts: {
    heading: FONT.display,
    display: FONT.display,
    body: FONT.ui,
    mono: FONT.mono,
  },
  fontSizes: {
    xs: '0.75rem',    // 12px
    sm: '0.875rem',   // 14px
    md: '1rem',       // 16px
    lg: '1.125rem',   // 18px
    xl: '1.25rem',    // 20px
    '2xl': '1.5rem',  // 24px
    '3xl': '1.875rem', // 30px
    '4xl': '2.25rem', // 36px
    '5xl': '3rem',    // 48px
    '6xl': '3.75rem', // 60px
  },
  fontWeights: {
    hairline: 100,
    thin: 200,
    light: 300,
    normal: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
    extrabold: 800,
    black: 900,
  },
  lineHeights: {
    none: 1,
    tight: 1.25,
    snug: 1.375,
    normal: 1.5,
    relaxed: 1.625,
    loose: 2,
  },
  colors: {
    brand: {
      50: '#f3f0ff',
      100: '#e5deff',
      200: '#b197fc',
      300: '#b197fc',  // primary accent
      400: '#8b5cf6',
      500: '#7c3aed',
      600: '#6d28d9',
      700: '#5b21b6',
      800: '#4c1d95',
      900: '#2e1065',
    },
    // Design token surfaces
    surface: {
      app: '#151419',
      card: '#1c1b21',
      swatch: '#292830',
    },
    // Semantic border colors
    border: {
      default: '#2d2c33',
      active: '#b197fc',
      divider: '#27262d',
    },
    gray: {
      750: '#25242b',
      800: '#1c1b21',
      850: '#1c1b21',
      900: '#151419',
    },
  },
  styles: {
    global: () => ({
      body: {
        bg: T.bg,
        color: T.text,
      },
      // Loading placeholders and "connecting" controls breathe instead of looking dead.
      '@keyframes nxPulse': {
        '0%, 100%': { opacity: 1 },
        '50%': { opacity: 0.55 },
      },
      '.nx-pulse': { animation: 'nxPulse 1.6s ease-in-out infinite' },
      // Dialogs scale in on wide screens; bottom sheets slide up on phones.
      '@keyframes nxModalIn': {
        from: { opacity: 0, transform: 'translate(-50%, -50%) scale(.97)' },
        to: { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' },
      },
      '@keyframes nxSheetIn': {
        from: { transform: 'translateY(100%)' },
        to: { transform: 'translateY(0)' },
      },
      '.nx-menu-item:hover:not(:disabled)': { background: T.border },
      '@keyframes nxPopIn': {
        from: { opacity: 0, transform: 'translateY(-4px)' },
        to: { opacity: 1, transform: 'none' },
      },
    }),
  },
  components: {
    Drawer: {
      baseStyle: () => ({
        dialog: {
          bg: '#1c1b21',
          boxShadow: 'none',
          border: '1px solid #2d2c33',
        },
      }),
    },
    Button: {
      baseStyle: {
        fontWeight: 600,
        borderRadius: '10px',
        fontFamily: 'body',
      },
    },
    Heading: {
      baseStyle: {
        fontFamily: 'heading',
        fontWeight: 600,
        lineHeight: 'tight',
        letterSpacing: '-0.02em',
      },
      sizes: {
        '4xl': { fontSize: '2xl', fontWeight: 600 },
        '3xl': { fontSize: 'xl', fontWeight: 600 },
        '2xl': { fontSize: 'lg', fontWeight: 600 },
        'xl':  { fontSize: 'md', fontWeight: 600 },
        'lg':  { fontSize: 'sm', fontWeight: 600 },
        'md':  { fontSize: 'xs', fontWeight: 'semibold' },
        'sm':  { fontSize: 'xs', fontWeight: 'semibold' },
      },
    },
    Text: {
      baseStyle: {
        fontFamily: 'body',
        lineHeight: 'normal',
      },
    },
    FormLabel: {
      baseStyle: () => ({
        color: T.muted,
        fontFamily: 'body',
        fontWeight: 500,
        fontSize: 'sm',
      }),
    },
    Input: {
      baseStyle: {
        fontFamily: 'body',
        fontSize: 'md',
      },
      variants: {
        outline: {
          field: {
            bg: T.bg,
            borderColor: T.border,
            borderWidth: '1px',
            borderRadius: '10px',
            color: T.text,
            _hover: { borderColor: T.range },
            _focus: { borderColor: T.accent, boxShadow: 'none' },
          },
        },
      },
      defaultProps: { variant: 'outline' },
    },
    Select: {
      baseStyle: () => ({
        field: {
          bg: T.bg,
          borderColor: T.border,
          borderRadius: '10px',
          fontFamily: 'body',
          fontSize: 'md',
          _hover: { borderColor: T.range },
        },
      }),
    },
    Switch: {
      baseStyle: () => ({
        track: {
          bg: '#34333b',
          _checked: { bg: '#b197fc' },
        },
      }),
    },
    Card: {
      baseStyle: () => ({
        container: {
          bg: '#1c1b21',
          borderRadius: '16px',
          boxShadow: 'none',
          border: '1px solid #2d2c33',
        },
      }),
    },
    Badge: {
      baseStyle: {
        borderRadius: 'md',
      },
      variants: {
        solid: () => ({
          bg: '#b197fc',
          color: '#16141c',
        }),
        subtle: () => ({
          bg: 'rgba(177,151,252,0.15)',
          color: '#b197fc',
        }),
      },
    },
    // On phones every modal is a bottom sheet: full width, rising from the
    // bottom edge with a grab handle, as tall as its content up to the screen.
    Modal: {
      baseStyle: () => ({
        dialogContainer: {
          alignItems: { base: 'flex-end', md: 'center' },
        },
        dialog: {
          bg: T.surface,
          border: `1px solid ${T.border}`,
          my: { base: 0, md: '3.75rem' },
          mx: { base: 0, md: 4 },
          borderRadius: { base: '20px 20px 0 0', md: '20px' },
          boxShadow: { base: 'none', md: '0 30px 80px rgba(0,0,0,.5)' },
          borderBottomWidth: { base: 0, md: '1px' },
          maxH: { base: '94dvh', md: 'calc(100dvh - 7.5rem)' },
          pb: { base: 'env(safe-area-inset-bottom, 0px)', md: 0 },
          _before: {
            content: '""', display: { base: 'block', md: 'none' }, flexShrink: 0,
            w: '36px', h: '4px', borderRadius: 'full', bg: T.borderStrong, mx: 'auto', mt: '8px',
          },
        },
        header: { color: T.text, fontFamily: FONT.display, fontWeight: 600, letterSpacing: '-0.02em' },
        body: { color: T.text2, overflowY: 'auto' },
      }),
      sizes: {
        md: { dialog: { maxW: { base: '100%', md: 'md' } } },
      },
    },
  },
});

export default theme;
