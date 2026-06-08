import { Flex, Box, VStack, Heading, Text, List, ListItem, ListIcon, Button, Badge, Stack, useColorModeValue } from '@chakra-ui/react';
import { CheckCircleIcon } from '@chakra-ui/icons';
import Link from 'next/link';
import { useGetUser } from '@/lib/api';
import { useEffect } from 'react';

export type PricingProps = {
  is_signup?: boolean;
}

export default function Pricing({ is_signup }: PricingProps) {
  const cardBg = useColorModeValue('white', 'gray.800');
  const cardBorder = useColorModeValue('gray.200', 'gray.700');

  const features = [
    'Unlimited transactions',
    'AI categorization',
    'Bank statement file import',
    '14-day free trial',
  ];

  return (
    <Flex align="center" justify="center" bg={useColorModeValue('gray.50', 'gray.900')} px={4} padding={10}>
      <Stack direction={{ base: 'column', md: 'row' }} spacing={8} align="center">
        {/* Monthly Plan */}
        <Box
          w="sm"
          p={6}
          bg={cardBg}
          border="1px solid"
          borderColor={cardBorder}
          rounded="xl"
          shadow="md"
          display="flex"
          flexDirection="column"
          justifyContent="space-between"
          minH="460px"
        >
          <VStack spacing={2} mb={4}>
            <Heading size="md">Monthly Plan</Heading>
            <Text fontSize="4xl" fontWeight="bold">$9.99/mo</Text>
            <Text color="gray.500">14-day free trial included</Text>
          </VStack>
          <List spacing={2} mb={6}>
            {features.map((feature) => (
              <ListItem key={feature}>
                <ListIcon as={CheckCircleIcon} color="green.400" />
                {feature}
              </ListItem>
            ))}
          </List>
          {is_signup ? (
            <Link href={`/signup`}>
              <Button colorScheme="purple" w="full">Choose Monthly</Button>
            </Link>
          ) : (
            <Link href={`${process.env.NEXT_PUBLIC_API_URL}/checkout`}>
              <Button colorScheme="purple" w="full">Choose Monthly</Button>
            </Link>
          )}
        </Box>

        {/* Yearly Plan */}
        <Box
          w="sm"
          p={6}
          bg={cardBg}
          border="2px solid"
          borderColor="purple.500"
          rounded="xl"
          shadow="lg"
          display="flex"
          flexDirection="column"
          justifyContent="space-between"
          minH="460px"
          position="relative" >
          <Badge colorScheme="purple" position="absolute" top={4} right={4}>
            Save 20%
          </Badge>
          <VStack spacing={2} mb={4}>
            <Heading size="md">Yearly Plan</Heading>
            <Text fontSize="4xl" fontWeight="bold">$94.99/yr</Text>
            <Text color="gray.500">14-day free trial included</Text>
          </VStack>
          <List spacing={2} mb={6}>
            {features.map((feature) => (
              <ListItem key={feature}>
                <ListIcon as={CheckCircleIcon} color="green.400" />
                {feature}
              </ListItem>
            ))}
          </List>
          {is_signup ? (
            <Link href={`/signup`}>
              <Button colorScheme="purple" w="full">Choose Yearly</Button>
            </Link>
          ) : (
            <Link href={`${process.env.NEXT_PUBLIC_API_URL}/checkout?is_yearly=true`}>
              <Button colorScheme="purple" w="full">Choose Yearly</Button>
            </Link>
          )}
        </Box>
      </Stack>
    </Flex>
  )
};