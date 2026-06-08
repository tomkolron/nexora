'use client';

import { useEffect } from 'react';
import { Box, Button, Heading, Text, VStack, useColorModeValue } from '@chakra-ui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faExclamationTriangle, faRedo } from '@fortawesome/free-solid-svg-icons';

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Log the error to an error reporting service
    console.error(error);
  }, [error]);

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
          <Box color="red.500">
            <FontAwesomeIcon icon={faExclamationTriangle} size="3x" />
          </Box>
          <VStack spacing={2}>
            <Heading size="lg">Something went wrong!</Heading>
            <Text color={color}>
              We apologize for the inconvenience. An unexpected error has occurred.
            </Text>
            {process.env.NODE_ENV === 'development' && (
              <Box 
                p={2} 
                bg={useColorModeValue('red.50', 'red.900')} 
                color="red.500" 
                borderRadius="md" 
                fontSize="sm"
                fontFamily="mono"
                w="full"
                overflowX="auto"
              >
                {error.message}
              </Box>
            )}
          </VStack>
          <Button 
            colorScheme="brand" 
            onClick={reset}
            leftIcon={<FontAwesomeIcon icon={faRedo} />}
          >
            Try again
          </Button>
        </VStack>
      </Box>
    </Box>
  );
}

