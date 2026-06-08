import { extendTheme } from '@chakra-ui/react';

const theme = extendTheme({
  config: {
    initialColorMode: 'dark',
    useSystemColorMode: false,
  },
  fonts: {
    heading: 'var(--font-inter), system-ui, sans-serif',
    display: 'var(--font-inter), system-ui, sans-serif',
    body: 'var(--font-inter), system-ui, sans-serif',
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
      50: '#E5F0FF',
      100: '#B8D5FF',
      200: '#8ABBFF',
      300: '#5CA1FF',
      400: '#2E87FF',
      500: '#006DFF',
      600: '#0057CC',
      700: '#004199',
      800: '#002B66',
      900: '#001533',
    },
    gray: {
      750: '#1e2837',
    },
  },
  styles: {
    global: (props: { colorMode: string }) => ({
      body: {
        bg: props.colorMode === 'dark' ? 'gray.900' : 'gray.50',
        color: props.colorMode === 'dark' ? 'white' : 'gray.800',
      },
    }),
  },
  components: {
    Drawer: {
      baseStyle: (props: { colorMode: string }) => ({
        dialog: {
          bg: props.colorMode === 'dark' ? 'gray.800' : 'white',
          boxShadow: 'xl',
        },
      }),
    },
    Button: {
      baseStyle: {
        fontWeight: 'semibold',
        borderRadius: 'lg',
        fontFamily: 'body',
      },
    },
    Heading: {
      baseStyle: {
        fontFamily: 'heading',
        fontWeight: 'semibold',
        lineHeight: 'tight',
        letterSpacing: '-0.025em',
      },
      sizes: {
        '4xl': {
          fontSize: '2xl',
          fontWeight: 'bold',
        },
        '3xl': {
          fontSize: 'xl',
          fontWeight: 'bold',
        },
        '2xl': {
          fontSize: 'lg',
          fontWeight: 'semibold',
        },
        'xl': {
          fontSize: 'md',
          fontWeight: 'semibold',
        },
        'lg': {
          fontSize: 'sm',
          fontWeight: 'semibold',
        },
        'md': {
          fontSize: 'xs',
          fontWeight: 'medium',
        },
        'sm': {
          fontSize: 'xs',
          fontWeight: 'medium',
        },
      },
    },
    Text: {
      baseStyle: {
        fontFamily: 'body',
        lineHeight: 'normal',
      },
    },
    FormLabel: {
      baseStyle: (props: { colorMode: string }) => ({
        color: props.colorMode === 'dark' ? 'gray.300' : 'gray.600',
        fontFamily: 'body',
        fontWeight: 'medium',
        fontSize: 'sm',
      }),
    },
    Input: {
      baseStyle: {
        fontFamily: 'body',
        fontSize: 'md',
      },
    },
    Select: {
      baseStyle: (props: { colorMode: string }) => ({
        field: {
          bg: props.colorMode === 'dark' ? 'gray.700' : 'white',
          borderColor: props.colorMode === 'dark' ? 'gray.600' : 'gray.200',
          fontFamily: 'body',
          fontSize: 'md',
          _hover: {
            borderColor: props.colorMode === 'dark' ? 'gray.500' : 'gray.300',
          },
        },
      }),
    },
    Switch: {
      baseStyle: (props: { colorMode: string }) => ({
        track: {
          bg: props.colorMode === 'dark' ? 'gray.700' : 'gray.200',
          _checked: {
            bg: 'brand.500',
          },
        },
      }),
    },
    Card: {
      baseStyle: (props: { colorMode: string }) => ({
        container: {
          bg: props.colorMode === 'dark' ? 'gray.800' : 'white',
          borderRadius: 'xl',
          boxShadow: 'lg',
          border: '1px solid',
          borderColor: props.colorMode === 'dark' ? 'gray.700' : 'gray.100',
        },
      }),
    },
    Badge: {
      baseStyle: {
        borderRadius: 'md',
      },
      variants: {
        solid: (props: { colorMode: string }) => ({
          bg: props.colorMode === 'dark' ? 'purple.400' : 'purple.500',
          color: 'white',
        }),
      },
    },
  },
});

export default theme; 