import { Box, HStack, Link as ChakraLink, useColorModeValue } from '@chakra-ui/react';
import NextLink from 'next/link';
import type { ElementType } from 'react';
import SocialLink from './SocialLink';

type FooterProps = {
  show_social_links?: boolean,
}

export default function Footer({ show_social_links = true }: FooterProps) {
    const linkColor = useColorModeValue('blue.600', 'blue.300');
    
    return (
      <Box 
        mt={80} 
        py={10} 
        borderColor="gray.200" 
        textAlign="center" 
        fontSize="sm" 
        color="gray.500"
        fontFamily="body"
      >
        
        {/* Social Media Links */}
        {show_social_links && <SocialLink />}
        <HStack spacing={4} justify="center" mb={4}>
          {/* Cast: shared/ui type-checks against the *consumer's* @types/react, so
              NextLink's ReactNode differs nominally from Chakra's ElementType. */}
          <ChakraLink as={NextLink as ElementType} href="/privacy" color={linkColor} _hover={{ textDecoration: 'underline' }}>
            Privacy Policy
          </ChakraLink>
          <Box>•</Box>
          <ChakraLink href="/contact" color={linkColor} _hover={{ textDecoration: 'underline' }}>
            Contact
          </ChakraLink>
        </HStack>
        
        <Box>
          © {new Date().getFullYear()} Track Budget. All rights reserved.
        </Box>
      </Box>
    )
}