import { extendTheme } from '@chakra-ui/react';

const theme = extendTheme({
  config: {
    initialColorMode: 'dark',
    useSystemColorMode: false,
  },
  fonts: {
    heading: 'var(--font-manrope), system-ui, sans-serif',
    display: 'var(--font-manrope), system-ui, sans-serif',
    body: 'var(--font-manrope), system-ui, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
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
      200: '#c4b5fd',
      300: '#a78bfa',  // primary accent
      400: '#8b5cf6',
      500: '#7c3aed',
      600: '#6d28d9',
      700: '#5b21b6',
      800: '#4c1d95',
      900: '#2e1065',
    },
    // Design token surfaces
    surface: {
      app: '#0e0f13',
      card: '#15171d',
      swatch: '#272b34',
    },
    // Semantic border colors
    border: {
      default: '#2c313c',
      active: '#a78bfa',
      divider: '#21242c',
    },
    gray: {
      750: '#1e2837',
      800: '#1a1d24',
      850: '#15171d',
      900: '#0e0f13',
    },
  },
  styles: {
    global: () => ({
      body: {
        bg: '#0e0f13',
        color: '#ffffff',
      },
      // Loading placeholders and "connecting" controls breathe instead of looking dead.
      '@keyframes nxPulse': {
        '0%, 100%': { opacity: 1 },
        '50%': { opacity: 0.55 },
      },
      '.nx-pulse': { animation: 'nxPulse 1.6s ease-in-out infinite' },
    }),
  },
  components: {
    Drawer: {
      baseStyle: () => ({
        dialog: {
          bg: '#15171d',
          boxShadow: 'none',
          border: '2px solid #2c313c',
        },
      }),
    },
    Button: {
      baseStyle: {
        fontWeight: 'bold',
        borderRadius: 'lg',
        fontFamily: 'body',
      },
    },
    Heading: {
      baseStyle: {
        fontFamily: 'heading',
        fontWeight: 'extrabold',
        lineHeight: 'tight',
        letterSpacing: '-0.025em',
      },
      sizes: {
        '4xl': { fontSize: '2xl', fontWeight: 'extrabold' },
        '3xl': { fontSize: 'xl', fontWeight: 'extrabold' },
        '2xl': { fontSize: 'lg', fontWeight: 'extrabold' },
        'xl':  { fontSize: 'md', fontWeight: 'bold' },
        'lg':  { fontSize: 'sm', fontWeight: 'bold' },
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
        color: '#c6cad4',
        fontFamily: 'body',
        fontWeight: 'semibold',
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
            bg: '#15171d',
            borderColor: '#2c313c',
            borderWidth: '2px',
            color: '#e8eaf0',
            _hover: { borderColor: '#a78bfa' },
            _focus: { borderColor: '#a78bfa', boxShadow: 'none' },
          },
        },
      },
      defaultProps: { variant: 'outline' },
    },
    Select: {
      baseStyle: () => ({
        field: {
          bg: '#15171d',
          borderColor: '#2c313c',
          fontFamily: 'body',
          fontSize: 'md',
          _hover: { borderColor: '#a78bfa' },
        },
      }),
    },
    Switch: {
      baseStyle: () => ({
        track: {
          bg: '#373d49',
          _checked: { bg: '#a78bfa' },
        },
      }),
    },
    Card: {
      baseStyle: () => ({
        container: {
          bg: '#15171d',
          borderRadius: '12px',
          boxShadow: 'none',
          border: '2px solid #2c313c',
        },
      }),
    },
    Badge: {
      baseStyle: {
        borderRadius: 'md',
      },
      variants: {
        solid: () => ({
          bg: '#a78bfa',
          color: '#16181f',
        }),
        subtle: () => ({
          bg: 'rgba(167,139,250,0.15)',
          color: '#a78bfa',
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
          bg: '#15171d',
          border: '2px solid #2c313c',
          boxShadow: 'none',
          my: { base: 0, md: '3.75rem' },
          mx: { base: 0, md: 4 },
          borderRadius: { base: '22px 22px 0 0', md: '14px' },
          borderBottomWidth: { base: 0, md: '2px' },
          maxH: { base: '94dvh', md: 'calc(100dvh - 7.5rem)' },
          pb: { base: 'env(safe-area-inset-bottom, 0px)', md: 0 },
          _before: {
            content: '""', display: { base: 'block', md: 'none' }, flexShrink: 0,
            w: '40px', h: '5px', borderRadius: 'full', bg: '#373d49', mx: 'auto', mt: '8px',
          },
        },
        header: { color: '#ffffff' },
        body: { color: '#e8eaf0', overflowY: 'auto' },
      }),
      sizes: {
        md: { dialog: { maxW: { base: '100%', md: 'md' } } },
      },
    },
  },
});

export default theme;
