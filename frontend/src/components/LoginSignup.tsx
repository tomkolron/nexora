'use client';

import { Box, Button, Heading, Text, VStack } from '@chakra-ui/react';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18">
    <path fill="#4285F4" d="M16.51 8H8.98v3h4.3c-.18 1-.74 1.48-1.6 2.04v2.01h2.6a7.8 7.8 0 0 0 2.38-5.88c0-.57-.05-.66-.15-1.18z"/>
    <path fill="#34A353" d="M8.98 17c2.16 0 3.97-.72 5.3-1.94l-2.6-2a4.8 4.8 0 0 1-7.18-2.54H1.83v2.07A8 8 0 0 0 8.98 17z"/>
    <path fill="#FBBC05" d="M4.5 10.52a4.8 4.8 0 0 1 0-3.04V5.41H1.83a8 8 0 0 0 0 7.18z"/>
    <path fill="#EA4335" d="M8.98 4.18c1.17 0 2.23.4 3.06 1.2l2.3-2.3A8 8 0 0 0 1.83 5.4L4.5 7.49a4.77 4.77 0 0 1 4.48-3.31z"/>
  </svg>
);

export default function LoginSignup() {
  const handleGoogleLogin = async () => {
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url: `${API_BASE_URL}/auth/google/login?mobile=true` });
    } else {
      window.location.href = `${API_BASE_URL}/auth/google/login`;
    }
  };

  return (
    <Box minH="100vh" display="flex" alignItems="center" justifyContent="center" bg="gray.50">
      <Box bg="white" p={10} borderRadius="xl" boxShadow="lg" w="full" maxW="400px">
        <VStack spacing={8}>
          <VStack spacing={2}>
            <Heading size="lg" textAlign="center" color="gray.800">Nexora</Heading>
            <Text color="gray.600" textAlign="center">Sign in to control your home</Text>
          </VStack>

          <Button
            w="full"
            size="lg"
            variant="outline"
            leftIcon={<GoogleIcon />}
            onClick={handleGoogleLogin}
            borderColor="gray.300"
            color="gray.700"
            _hover={{ bg: 'gray.50' }}
          >
            Continue with Google
          </Button>
        </VStack>
      </Box>
    </Box>
  );
}
