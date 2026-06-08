'use client';
import { useState, useCallback, useEffect, useRef } from 'react';
import { Button, useToast } from '@chakra-ui/react';
import { useCreatePlaidLinkToken, useExchangePlaidToken } from '@/lib/api';
import { mutate } from 'swr';

interface PlaidLinkProps {
  accountId?: string;
  country: string;
  onSuccess?: () => void;
  onGetName: () => string;
}

export default function PlaidLink({ accountId, country, onSuccess, onGetName }: PlaidLinkProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [tempData, setTempData] = useState<{ name: string; accountId?: string } | null>(null);
  const plaidWindowRef = useRef<Window | null>(null);
  const { createLinkToken } = useCreatePlaidLinkToken();
  const { exchangeToken } = useExchangePlaidToken();
  const toast = useToast();

  // Listen for messages from the Plaid popup
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      // Security: Only accept messages from our domain or Plaid
      if (event.origin !== window.location.origin && !event.origin.includes('plaid.com')) {
        return;
      }

      // Handle Plaid success
      if (event.data?.type === 'plaid-success' && tempData) {
        const { publicToken, metadata } = event.data;
        
        try {
          const integrationName = tempData.name || metadata?.institution?.name || 'Plaid Account';
          const tempIntegrationId = crypto.randomUUID();
          
          await exchangeToken(
            tempIntegrationId,
            publicToken,
            metadata?.institution?.institution_id || '',
            metadata?.accounts?.map((acc: any) => ({
              accountId: acc.id,
              name: acc.name,
              mask: acc.mask,
              type: acc.type,
              subtype: acc.subtype,
            })) || [],
            integrationName,
            tempData.accountId
          );

          toast({
            title: 'Success',
            description: 'Bank account linked successfully! Syncing transactions...',
            status: 'success',
            duration: 5000,
            isClosable: true,
          });

          setIsLoading(false);
          setTempData(null);
          onSuccess?.();
          
          setTimeout(() => {
            mutate('/bank-integrations');
          }, 100);
        } catch (error: any) {
          toast({
            title: 'Error',
            description: error.message || 'Failed to link bank account',
            status: 'error',
            duration: 5000,
            isClosable: true,
          });
          setIsLoading(false);
        }
      }

      // Handle Plaid exit/cancel
      if (event.data?.type === 'plaid-exit') {
        setIsLoading(false);
        setTempData(null);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [tempData, exchangeToken, toast, onSuccess]);

  // Monitor if the Plaid window is closed
  useEffect(() => {
    if (!plaidWindowRef.current || !isLoading) return;

    const checkWindow = setInterval(() => {
      if (plaidWindowRef.current && plaidWindowRef.current.closed) {
        plaidWindowRef.current = null;
        setIsLoading(false);
        setTempData(null);
      }
    }, 500);

    return () => clearInterval(checkWindow);
  }, [isLoading]);

  const handleOpenPlaid = async () => {
    const name = onGetName();
    
    if (!name.trim()) {
      toast({
        title: 'Error',
        description: 'Please enter a name for this integration',
        status: 'error',
        duration: 3000,
        isClosable: true,
      });
      return;
    }

    setIsLoading(true);
    
    try {
      // Store the name and accountId for later use
      setTempData({ name, accountId });

      // Get Plaid Link token
      const response = await createLinkToken();
      const linkToken = response.linkToken;

      // Create a URL for our Plaid popup page
      const plaidPopupUrl = `/plaid-popup?token=${encodeURIComponent(linkToken)}`;
      
      // Open Plaid in a new window (centered popup)
      const width = 500;
      const height = 700;
      const left = window.screen.width / 2 - width / 2;
      const top = window.screen.height / 2 - height / 2;
      
      const plaidWindow = window.open(
        plaidPopupUrl,
        'PlaidLink',
        `width=${width},height=${height},left=${left},top=${top},toolbar=no,location=no,status=no,menubar=no,scrollbars=yes,resizable=yes`
      );

      if (!plaidWindow) {
        throw new Error('Failed to open Plaid window. Please allow popups for this site.');
      }

      plaidWindowRef.current = plaidWindow;
      plaidWindow.focus();

    } catch (error: any) {
      toast({
        title: 'Error',
        description: error.message || 'Failed to initialize Plaid Link',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      setIsLoading(false);
      setTempData(null);
    }
  };

  return (
    <Button
      colorScheme="green"
      onClick={handleOpenPlaid}
      isLoading={isLoading}
      loadingText="Opening Plaid..."
      w="full"
    >
      Connect with Plaid
    </Button>
  );
}
