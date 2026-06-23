'use client';

import { Box, Button, Heading, Text, VStack, useColorModeValue } from '@chakra-ui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faHome, faSearch } from '@fortawesome/free-solid-svg-icons';
import Link from 'next/link';

export default function NotFound() {
  const bg = useColorModeValue('white', 'gray.800');
  const color = useColorModeValue('gray.600', 'gray.300');

  return (
    <Box 
      minH="100vh" 
      display="flex" 
      alignItems="center" 
      justifyContent="center" 
      bg={useColorModeValue('gray.50', 'gray.900')}
      p={4}
    >
      <Box 
        bg={bg} 
        p={8} 
        borderRadius="xl" 
        boxShadow="xl" 
        maxW="md" 
        w="full"
        textAlign="center"
      >
        <VStack spacing={6}>
          <Box color="brand.500">
            <FontAwesomeIcon icon={faSearch} size="3x" />
          </Box>
          <VStack spacing={2}>
            <Heading size="2xl" bgClip="text" bgGradient="linear(to-r, brand.400, brand.600)">
              404
            </Heading>
            <Heading size="md">Page Not Found</Heading>
            <Text color={color}>
              The page you are looking for doesn't exist or has been moved.
            </Text>
          </VStack>
          <Link href="/dashboard" passHref>
            <Button 
              colorScheme="brand" 
              leftIcon={<FontAwesomeIcon icon={faHome} />}
            >
              Go Home
            </Button>
          </Link>
        </VStack>
      </Box>
    </Box>
  );
}

