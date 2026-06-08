'use client';

import { Box, Button, Flex, Text, useColorModeValue, useToast } from '@chakra-ui/react';
import { useGetUser } from '@/lib/api';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faUserSecret, faSignOutAlt } from '@fortawesome/free-solid-svg-icons';
import { useRouter } from 'next/navigation';

export default function ImpersonationWrapper({ children }: { children: React.ReactNode }) {
  const { data: user, isLoading, error } = useGetUser(false);
  const router = useRouter();
  const toast = useToast();
  
  // Don't show anything if there's an error or still loading or no user
  if (error || isLoading || !user) {
    return <>{children}</>;
  }
  
  // Only show impersonation UI if user is being impersonated
  const isImpersonating = user.is_impersonating === true;

  const handleStopImpersonation = async () => {
    try {
      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/admin/stop-impersonation`, {
        method: 'POST',
        credentials: 'include',
      });

      if (response.ok) {
        toast({
          title: 'Impersonation Stopped',
          description: 'You are back to your admin account',
          status: 'success',
          duration: 3000,
          isClosable: true,
        });
        // Redirect to admin users page
        router.push('/admin/users');
      } else {
        throw new Error('Failed to stop impersonation');
      }
    } catch (err) {
      toast({
        title: 'Error',
        description: 'Failed to stop impersonation. Please try again.',
        status: 'error',
        duration: 3000,
        isClosable: true,
      });
    }
  };

  return (
    <>
      {/* Red Border Overlay */}
      {isImpersonating && (
        <Box
          position="fixed"
          inset={0}
          border="4px solid"
          borderColor="red.500"
          pointerEvents="none"
          zIndex={9999}
        />
      )}
      
      {/* Impersonation Banner */}
      {isImpersonating && (
        <Box
          position="fixed"
          top={0}
          left={0}
          right={0}
          bg="red.500"
          color="white"
          py={2}
          px={4}
          zIndex={10000}
        >
          <Flex align="center" justify="space-between" maxW="container.2xl" mx="auto">
            <Flex align="center" gap={2}>
              <FontAwesomeIcon icon={faUserSecret} />
              <Text fontWeight="bold" fontSize={{ base: 'sm', md: 'md' }}>
                IMPERSONATION MODE: Viewing as {user?.name}
              </Text>
            </Flex>
            <Button
              size={{ base: 'xs', md: 'sm' }}
              colorScheme="whiteAlpha"
              leftIcon={<FontAwesomeIcon icon={faSignOutAlt} />}
              onClick={handleStopImpersonation}
            >
              Stop Impersonation
            </Button>
          </Flex>
        </Box>
      )}
      
      {/* Content with top padding when impersonating */}
      <Box pt={isImpersonating ? '48px' : 0}>
        {children}
      </Box>
    </>
  );
}

