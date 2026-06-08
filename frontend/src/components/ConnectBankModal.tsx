'use client';
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
  VStack,
  Button,
  Text,
  useToast,
  Tabs,
} from '@chakra-ui/react';
import React, { useState } from 'react';
import { useCreateBankIntegration, useGetUser, useIsVariationEnabled } from '@/lib/api';
import ConnectPlaid from './ConnectPlaid';
import ConnectScraper from './ConnectScraper';
import CountrySelector from './CountrySelector';
import { CountryCode } from '@/lib/constants';
import { UserVariationKey } from '@/types';

interface ConnectBankModalProps {
  isOpen: boolean;
  onClose: () => void;
  accountId: string;
  accountName: string;
}

export default function ConnectBankModal({ isOpen, onClose, accountId, accountName }: ConnectBankModalProps) {
  const { data: user } = useGetUser();
  const { createIntegration } = useCreateBankIntegration();
  const toast = useToast();
  const [country, setCountry] = useState<CountryCode>((user?.country as CountryCode) || 'US');
  const [step, setStep] = useState(user?.country ? 1 : 0);

  // Update country when user data changes
  React.useEffect(() => {
    if (user?.country) {
      setCountry(user.country as CountryCode);
      setStep(1); // Auto-advance to connection step if country is already set
    }
  }, [user?.country]);

  // Reset modal state when it opens
  React.useEffect(() => {
    if (isOpen) {
      setCountry((user?.country as CountryCode) || 'US');
      setStep(user?.country ? 1 : 0);
    }
  }, [isOpen, user?.country]);
  
  const [newBankType, setNewBankType] = useState('beinleumi');
  const [newAccount, setNewAccount] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleCountryChange = (newCountry: CountryCode) => {
    setCountry(newCountry);
    setStep(1);
  };

  const handleAddIntegration = async () => {
    if (!newAccount.trim() || !newPassword.trim()) {
      toast({
        title: 'Missing fields',
        description: 'Please fill in all fields',
        status: 'warning',
        duration: 3000,
        isClosable: true,
      });
      return;
    }

    setIsSubmitting(true);
    try {
      await createIntegration({
        bank_type: newBankType,
        name: accountName,
        account: newAccount,
        password: newPassword,
        account_id: accountId,
      });
      
      toast({
        title: 'Integration added',
        description: 'Your bank account is now connected and syncing transactions',
        status: 'success',
        duration: 5000,
        isClosable: true,
      });
      
      // Reset form
      setNewAccount('');
      setNewPassword('');
      onClose();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error.message || 'Failed to add integration',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md">
      <ModalOverlay />
      {step === 0 && (
        <ModalContent>
          <ModalHeader>Connect Bank</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={6}>
            <VStack spacing={4} align="stretch">
              <Text fontSize="lg" fontWeight="semibold" textAlign="center">
                Select your country
              </Text>
              <Text fontSize="sm" color="gray.300" textAlign="center">
                Choose the country where your bank is located
              </Text>
              
              <CountrySelector
                selectedCountry={country}
                onCountryChange={handleCountryChange}
                userId={user?.id}
                showLabel={false}
                size="md"
              />

              <Button
                colorScheme="purple"
                onClick={() => setStep(1)}
                isDisabled={!country}
                mt={4}
              >
                Next: Connect Bank
              </Button>
            </VStack>
          </ModalBody>
        </ModalContent>
      )}
      {step === 1 && (
      <ModalContent>
        <ModalHeader>
          <VStack align="start" spacing={1}>
            <Text>Connect Bank to {accountName}</Text>
          </VStack>
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody pb={6}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setStep(0)}
            mb={4}
            leftIcon={<Text>←</Text>}
          >
            Back to Country Selection
          </Button>
          <Tabs 
            variant="soft-rounded" 
            colorScheme="purple" 
            size="sm"
            isLazy
          >
            {(user?.role === 'admin' || user?.role === 'super') && (
                country === 'IL' ? (
                  <ConnectScraper newBankType={newBankType} setNewBankType={setNewBankType} newAccount={newAccount} setNewAccount={setNewAccount} newPassword={newPassword} setNewPassword={setNewPassword} handleAddIntegration={handleAddIntegration} isSubmitting={isSubmitting} />
                ) : (
                  <ConnectPlaid accountId={accountId} accountName={accountName} onClose={onClose} country={country} />
                )
            )}
          </Tabs>
        </ModalBody>
      </ModalContent>
      )}
    </Modal>
  );
}
