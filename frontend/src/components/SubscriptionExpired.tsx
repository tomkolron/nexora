'use client';

import {
  Box,
  Button,
  Container,
  Heading,
  Text,
  VStack,
  HStack,
  useColorModeValue,
  Alert,
  AlertIcon,
  AlertTitle,
  AlertDescription,
  Badge,
  Divider,
  SimpleGrid,
  Icon,
  Flex,
} from '@chakra-ui/react';
import { CreditCard, Clock, Shield, CheckCircle } from 'lucide-react';
import Link from 'next/link';
import { useStartTrial } from '@/lib/api';
import { useState } from 'react';
import { useToast } from '@chakra-ui/react';

interface SubscriptionExpiredProps {
  onTrialStart?: () => void;
}

export default function SubscriptionExpired({ onTrialStart }: SubscriptionExpiredProps) {
  const { startTrial } = useStartTrial();
  const [isStartingTrial, setIsStartingTrial] = useState(false);
  const toast = useToast();

  const bg = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.200', 'gray.700');
  const textColor = useColorModeValue('gray.600', 'gray.300');

  const handleStartTrial = async () => {
    setIsStartingTrial(true);
    try {
      await startTrial();
      toast({
        title: 'Trial started!',
        description: 'Your 14-day free trial has begun. Enjoy full access to all features!',
        status: 'success',
        duration: 5000,
        isClosable: true,
      });
      if (onTrialStart) {
        onTrialStart();
      }
    } catch (error) {
      toast({
        title: 'Error starting trial',
        description: 'Unable to start trial. Please try again or contact support.',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsStartingTrial(false);
    }
  };

  const features = [
    { icon: CheckCircle, text: 'Unlimited transactions' },
    { icon: CheckCircle, text: 'AI categorization' },
    { icon: CheckCircle, text: 'Bank statement import' },
    { icon: CheckCircle, text: 'Real-time sync' },
  ];

  return (
    <Container maxW="4xl" py={12}>
      <VStack spacing={8} align="center">
        {/* Header */}
        <VStack spacing={4} textAlign="center">
          <Heading size="xl" color="red.500">
            Subscription Expired
          </Heading>
          <Text fontSize="lg" color={textColor} maxW="2xl">
            Your subscription has expired. Choose a plan below to continue enjoying all features, or start a free trial to explore the platform.
          </Text>
        </VStack>

          {/* Alert */}
          <Alert status="warning" borderRadius="md" maxW="2xl">
            <AlertIcon />
            <Box>
              <AlertTitle>Subscription Required!</AlertTitle>
              <AlertDescription>
                To continue using premium features, please subscribe to a plan or start your free trial.
              </AlertDescription>
            </Box>
          </Alert>

          {/* Trial Option */}
          <Box
            p={6}
            border="2px solid"
            borderColor="blue.200"
            borderRadius="xl"
            bg={useColorModeValue('blue.50', 'blue.900')}
            maxW="md"
            w="full"
          >
            <VStack spacing={4}>
              <Badge colorScheme="blue" fontSize="sm" px={3} py={1}>
                Free Trial
              </Badge>
              <VStack spacing={2}>
                <Heading size="md">14-Day Free Trial</Heading>
                <Text fontSize="sm" color={textColor} textAlign="center">
                  Try all premium features for 14 days, no credit card required
                </Text>
              </VStack>
              
              <SimpleGrid columns={2} spacing={2} w="full">
                {features.map((feature, index) => (
                  <HStack key={index} spacing={2}>
                    <Icon as={feature.icon} color="green.500" boxSize={4} />
                    <Text fontSize="sm">{feature.text}</Text>
                  </HStack>
                ))}
              </SimpleGrid>

              <Button
                colorScheme="blue"
                size="lg"
                w="full"
                onClick={handleStartTrial}
                isLoading={isStartingTrial}
                loadingText="Starting Trial..."
                leftIcon={<Clock />}
              >
                Start Free Trial
              </Button>
            </VStack>
          </Box>

          <Divider />

          {/* Subscription Plans */}
          <VStack spacing={4}>
            <Heading size="md">Or choose a subscription plan</Heading>
            
            <SimpleGrid columns={{ base: 1, md: 2 }} spacing={6} w="full" maxW="2xl">
              {/* Monthly Plan */}
              <Box
                p={6}
                border="1px solid"
                borderColor={borderColor}
                borderRadius="xl"
                bg={bg}
                w="full"
              >
                <VStack spacing={4} align="stretch">
                  <VStack spacing={2}>
                    <Heading size="md">Monthly Plan</Heading>
                    <Text fontSize="3xl" fontWeight="bold">$9.99</Text>
                    <Text fontSize="sm" color={textColor}>per month</Text>
                  </VStack>
                  
                  <Button
                    colorScheme="purple"
                    size="lg"
                    w="full"
                    as={Link}
                    href={`${process.env.NEXT_PUBLIC_API_URL}/checkout`}
                    leftIcon={<CreditCard />}
                  >
                    Subscribe Monthly
                  </Button>
                </VStack>
              </Box>

              {/* Yearly Plan */}
              <Box
                p={6}
                border="2px solid"
                borderColor="purple.500"
                borderRadius="xl"
                bg={bg}
                w="full"
                position="relative"
              >
                <Badge
                  colorScheme="purple"
                  position="absolute"
                  top={-2}
                  right={4}
                  fontSize="xs"
                >
                  Save 20%
                </Badge>
                
                <VStack spacing={4} align="stretch">
                  <VStack spacing={2}>
                    <Heading size="md">Yearly Plan</Heading>
                    <Text fontSize="3xl" fontWeight="bold">$94.99</Text>
                    <Text fontSize="sm" color={textColor}>per year</Text>
                  </VStack>
                  
                  <Button
                    colorScheme="purple"
                    size="lg"
                    w="full"
                    as={Link}
                    href={`${process.env.NEXT_PUBLIC_API_URL}/checkout?is_yearly=true`}
                    leftIcon={<CreditCard />}
                  >
                    Subscribe Yearly
                  </Button>
                </VStack>
              </Box>
            </SimpleGrid>
          </VStack>

          {/* Security Note */}
          <Box
            p={4}
            bg={useColorModeValue('gray.50', 'gray.700')}
            borderRadius="md"
            maxW="2xl"
            w="full"
          >
            <HStack spacing={3} justify="center">
              <Icon as={Shield} color="green.500" boxSize={5} />
              <Text fontSize="sm" color={textColor} textAlign="center">
                Secure payment processing. Cancel anytime with no questions asked.
              </Text>
            </HStack>
          </Box>
      </VStack>
    </Container>
  );
}
