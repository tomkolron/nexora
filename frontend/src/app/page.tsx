'use client';

import Footer from '@/components/Footer';
import { useGetUser } from '@/lib/api';
import {
  Box,
  Button,
  Container,
  Flex,
  Heading,
  Image,
  SimpleGrid,
  Stack,
  Text,
  useColorModeValue,
  Icon,
  HStack,
  useBreakpointValue,
  Badge,
  VStack,
} from '@chakra-ui/react';
import { ShieldCheck, Wallet, Users, Zap, BarChart2, Building2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useMemo } from 'react';
import CashFlowSummary from '@/components/transactions/CashFlowSummary';
import { Cell, ResponsiveContainer, BarChart, Bar, XAxis, YAxis } from 'recharts';
import Pricing from '@/components/Pricing';

const features = [
  { icon: Wallet, title: 'Import Bank Statements', description: 'Upload XLS, XLSX, CSV, or PDF exports from your bank. We support Israeli and international banks.' },
  { icon: Zap, title: 'AI Auto-categorization', description: 'Transactions are automatically grouped into categories the moment you upload. No manual sorting.' },
  { icon: BarChart2, title: 'Budget Tracking', description: 'Set spending goals per category and see at a glance where you stand — weekly, monthly, or yearly.' },
  { icon: Users, title: 'Shared Expenses', description: 'Split bills and track what you owe across friends or family.' },
  { icon: Building2, title: 'Bank Account Sync', description: 'Connect your bank account for automatic transaction syncing. Supported for select Israeli banks.' },
  { icon: ShieldCheck, title: 'Bank-Level Security', description: 'All transaction data is encrypted at rest. Your financial data never leaves our servers unencrypted.' },
];

// Demo data for interactive widgets
const demoTransactions = [
  { id: '1', amount: -89.50, category: 'Groceries', source: 'Whole Foods', details: 'Weekly shopping', created_at: '2025-10-15', account: 'Checking' },
  { id: '2', amount: -45.00, category: 'Restaurants', source: 'Italian Restaurant', details: 'Dinner', created_at: '2025-10-14', account: 'Credit Card' },
  { id: '3', amount: -1200.00, category: 'Rent', source: 'Landlord', details: 'Monthly rent', created_at: '2025-10-01', account: 'Checking' },
  { id: '4', amount: 3500.00, category: 'Salary', source: 'Company Inc', details: 'Monthly salary', created_at: '2025-10-01', account: 'Checking' },
  { id: '5', amount: -65.00, category: 'Utilities', source: 'Electric Company', details: 'Electric bill', created_at: '2025-10-10', account: 'Checking' },
  { id: '6', amount: -120.00, category: 'Transportation', source: 'Gas Station', details: 'Gas & Metro', created_at: '2025-10-12', account: 'Credit Card' },
  { id: '7', amount: -35.00, category: 'Entertainment', source: 'Cinema', details: 'Movie tickets', created_at: '2025-10-16', account: 'Credit Card' },
  { id: '8', amount: -250.00, category: 'Shopping', source: 'Clothing Store', details: 'New clothes', created_at: '2025-10-18', account: 'Credit Card' },
  { id: '9', amount: 500.00, category: 'Freelance', source: 'Client XYZ', details: 'Side project', created_at: '2025-10-20', account: 'Checking' },
];

const demoCategoryData = [
  { name: 'Rent', value: 1200, color: '#FF6384', budget: 1200 },
  { name: 'Groceries', value: 89.50, color: '#36A2EB', budget: 400 },
  { name: 'Restaurants', value: 45, color: '#FFCE56', budget: 200 },
  { name: 'Transportation', value: 120, color: '#4BC0C0', budget: 150 },
  { name: 'Shopping', value: 250, color: '#9966FF', budget: 200 },
  { name: 'Utilities', value: 65, color: '#FF9F40', budget: 100 },
  { name: 'Entertainment', value: 35, color: '#E57373', budget: 100 },
];

export default function LandingPage() {
  const user = useGetUser(false)
  const router = useRouter()
  const isDesktop = useBreakpointValue({ base: false, md: true });
  const textColor = 'gray.800';
  const [selectedBarIndex, setSelectedBarIndex] = useState<number | null>(0);
  
  const sortedData = useMemo(() => {
    return [...demoCategoryData].sort((a, b) => b.value - a.value);
  }, []);

  const bg = useColorModeValue('gray.50', 'gray.900');
  
  useEffect(() => {
    if (user.data?.is_paying) {
      router.push('/home')
    } else if (user.data?.id) {
        router.push('/checkout')
    }
  }, [user.data, router])


  const adjustColorBrightness = (color: string, percent: number) => {
    const num = parseInt(color.replace("#", ""), 16);
    const amt = Math.round(2.55 * percent);
    const R = (num >> 16) + amt;
    const G = (num >> 8 & 0x00FF) + amt;
    const B = (num & 0x0000FF) + amt;
    return "#" + (0x1000000 + (R < 255 ? R < 1 ? 0 : R : 255) * 0x10000 +
      (G < 255 ? G < 1 ? 0 : G : 255) * 0x100 +
      (B < 255 ? B < 1 ? 0 : B : 255)).toString(16).slice(1);
  };

  return (
    <Box 
      bg={bg} 
      minH="100vh" 
      w="100vw"
      position="relative"
      left="50%"
      right="50%"
      ml="-50vw"
      mr="-50vw"
      top="-30px"
      p={0}
    >
      {/* Full-Screen Hero */}
      <Box
        position="relative"
        minHeight={{ base: '70vh', lg: '100vh' }}
        width="100vw"
        overflow="hidden"
        display="flex"
        alignItems="center"
        justifyContent="center"
        bg={'linear-gradient(90deg,rgba(50, 207, 159, 1) 0%, rgba(89, 101, 221, 1) 50%, rgba(131, 58, 180, 1) 100%);'}
      >
        {/* Content Overlay */}
        <Container maxW="full" px={{ base: 6, md: 16 }} position="relative" zIndex={2} textAlign="left">
          <Flex
            direction={{ base: 'column', lg: 'row' }}
            align={'center'}
            justify="space-between"
            minH={{ base: '70vh', lg: '100vh' }}
            py={{ base: 8, md: 16 }}
            gap={{ base: 8, lg: 12 }}
          >
            {/* Left Side - Text Content */}
            <VStack
              spacing={{ base: 4, md: 6 }}
              align="flex-start"
              w={{ base: 'full', lg: '45%' }}
              maxW={{ base: 'full', lg: 'none' }}
            >
              {/* Logo */}
              <Box>
                <Image 
                  src="/logo.png" 
                  alt="Track Budget" 
                  width={{ base: 100, md: 150 }} 
                  height={{ base: 100, md: 150 }}
                />
              </Box>
              
              <Heading 
                fontSize={{ base: "3xl", md: "5xl", lg: "6xl", xl: "7xl" }}
                fontWeight="700" 
                color={textColor}
                lineHeight={{ base: 1.1, md: 1.1 }}
                fontFamily="display"
                letterSpacing="-0.03em"
                mb={6}
              >
                Understand where your money goes with Track Budget.
              </Heading>
              
              <Text 
                fontSize={{ base: "lg", md: "xl", lg: "2xl" }} 
                color={textColor} 
                lineHeight={{ base: 1.6, md: 1.6 }}
                fontWeight="400"
                fontFamily="body"
                mb={8}
                maxW="600px"
              >
                Track spending, set budgets, and manage finances effortlessly. Upload bank statements or enter transactions manually.
              </Text>
              

              {/* Buttons */}
              <Stack direction={{ base: "column", md: "row" }} spacing={4} align="stretch" w="full" maxW={{ base: "full", md: "500px" }}>
                <Link href="/signup" style={{ flex: 1 }}>
                  <Button
                    size={{ base: "lg", md: "lg" }}
                    colorScheme="purple"
                    bg="linear-gradient(135deg, #8B5CF6 0%, #7C3AED 100%)"
                    color="white"
                    _hover={{
                      bg: 'linear-gradient(135deg, #7C3AED 0%, #6D28D9 100%)',
                      transform: 'translateY(-2px)',
                      boxShadow: '0 10px 25px -5px rgba(139, 92, 246, 0.6)',
                    }}
                    _active={{ transform: 'translateY(0)' }}
                    px={{ base: 8, md: 8 }}
                    py={{ base: 6, md: 6 }}
                    fontSize={{ base: "lg", md: "xl" }}
                    fontWeight="bold"
                    w="full"
                    h={{ base: "56px", md: "64px" }}
                    borderRadius="xl"
                    transition="all 0.3s ease"
                  >
                    Start Free Trial →
                  </Button>
                </Link>
                <Link href="/dashboard?demo=true" style={{ flex: 1 }}>
                  <Button
                    size={{ base: "lg", md: "lg" }}
                    variant="outline"
                    color="white"
                    borderColor="whiteAlpha.600"
                    borderWidth="2px"
                    _hover={{
                      bg: 'whiteAlpha.400',
                      borderColor: 'white',
                      transform: 'translateY(-2px)',
                    }}
                    _active={{ transform: 'translateY(0)' }}
                    px={{ base: 8, md: 8 }}
                    py={{ base: 6, md: 6 }}
                    fontSize={{ base: "lg", md: "xl" }}
                    fontWeight="bold"
                    w="full"
                    h={{ base: "56px", md: "64px" }}
                    bg="whiteAlpha.200"
                    backdropFilter="blur(10px)"
                    borderRadius="xl"
                    transition="all 0.3s ease"
                  >
                    Try demo →
                  </Button>
                </Link>
              </Stack>
              <HStack
                spacing={3}
                color={textColor}
                fontSize="sm"
                fontWeight="medium"
              >
                <Text>14-day free trial</Text>
                <Text>•</Text>
                <Text>No credit card needed</Text>
                <Text>•</Text>
                <Text>Cancel anytime</Text>
              </HStack>
              <Text fontSize="sm" color={textColor} opacity={0.8}>
                Already have an account?{' '}
                <Link href="/login">
                  <Text as="span" fontWeight="semibold" textDecoration="underline" cursor="pointer">
                    Sign in
                  </Text>
                </Link>
              </Text>
            </VStack>

            {/* Right Side - Interactive Widgets Desktop mode */}
            {isDesktop && (
              <VStack
                w={{ base: 'full', lg: '50%' }}
                spacing={6}
                align="stretch"
              >
                {/* Cash Flow Summary */}
                <Box
                  bg={'gray.700'}
                  p={4}
                  borderRadius="xl"
                  boxShadow="2xl"
                  border="2px solid"
                  borderColor="whiteAlpha.500"
                >
                  <Text fontSize="sm" fontWeight="bold" color='gray.200' mb={3}>
                    Monthly Overview
                  </Text>
                  <CashFlowSummary transactions={demoTransactions} currency="$" />
                </Box>

                {/* Spending Chart */}
                <Box
                  bg={'gray.700'}
                  p={6}
                  borderRadius="xl"
                  boxShadow="2xl"
                  border="2px solid"
                  borderColor="whiteAlpha.500"
                >
                  <Text fontSize="md" fontWeight="bold" color='gray.200' mb={4}>
                    Spending by Category
                  </Text>
                  <Box h="300px" bg='gray.800' p={4} borderRadius="xl" boxShadow="2xl" border="2px solid" borderColor="whiteAlpha.500">
                    <ResponsiveContainer width="100%" height="100%" >
                      <BarChart data={sortedData} layout="vertical" barSize={24} margin={{ top: 5, right: 20, bottom: 5, left: 10 }}>
                        <XAxis type="number"  color='gray.200' tick={{ fill: 'white', fontSize: 12 }} tickFormatter={(v: number) => `-$${v}`} axisLine={false} tickLine={false} />
                        <YAxis type="category" dataKey="name" color='gray.200' tick={{ fill: 'white', stroke: 'gray.200', fontSize: 13, fontWeight: 600 }} width={120} interval={0} axisLine={false} tickLine={false} />
                        <Bar dataKey="value" radius={[0, 8, 8, 0]}>
                          {sortedData.map((entry, index) => {
                            const isSelected = selectedBarIndex === index;
                            const fill = isSelected ? adjustColorBrightness(entry.color, 15) : entry.color;
                            return (
                              <Cell 
                                key={`cell-${index}`} 
                                fill={fill}
                                onClick={() => setSelectedBarIndex(isSelected ? null : index)}
                                cursor="pointer"
                                style={{
                                  stroke: isSelected ? 'white' : 'none',
                                  strokeWidth: isSelected ? 2 : 0,
                                }}
                              />
                            );
                          })}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </Box>
                  
                  {/* Selected Category Info */}
                  {selectedBarIndex !== null && selectedBarIndex < sortedData.length && (
                    <Box 
                      mt={4}
                      p={3} 
                      bg={'gray.800'}
                      borderRadius="md" 
                      border="2px solid"
                      borderColor="purple.300"
                    >
                      <HStack justify="space-between">
                        <VStack align="flex-start" spacing={1}>
                          <Text fontSize="xs" color='gray.200'>Category</Text>
                          <Text fontSize="sm" fontWeight="bold" color='gray.200'>
                            {sortedData[selectedBarIndex].name}
                          </Text>
                        </VStack>
                        <VStack align="flex-end" spacing={1}>
                          <Text fontSize="xs" color='gray.200'>Spent</Text>
                          <Text fontSize="lg" fontWeight="bold" color="red.500">
                            -${sortedData[selectedBarIndex].value}
                          </Text>
                        </VStack>
                        <VStack align="flex-end" spacing={1}>
                          <Text fontSize="xs" color='gray.200'>Budget</Text>
                          <Text fontSize="md" fontWeight="semibold" color='gray.200'>
                            ${sortedData[selectedBarIndex].budget}
                          </Text>
                        </VStack>
                      </HStack>
                    </Box>
                  )}
                </Box>
              </VStack>
            )}
          </Flex>
        </Container>
      </Box>

      {/* Mobile Interactive Widgets Mobile mode*/}
      {!isDesktop && (
        <Box
          bg="linear-gradient(90deg, rgba(50, 207, 159, 1) 0%, rgba(89, 101, 221, 1) 50%, rgba(131, 58, 180, 1) 100%)"
          py={12}
          px={6}
        >
          <VStack spacing={6} align="stretch" w="full">
            {/* Cash Flow Summary */}
            <Box
              bg="gray.700"
              p={5}
              borderRadius="xl"
              boxShadow="2xl"
              border="2px solid"
              borderColor="whiteAlpha.500"
            >
              <Text fontSize="md" fontWeight="bold" color="gray.200" mb={4}>
                Monthly Overview
              </Text>
              <CashFlowSummary transactions={demoTransactions} currency="$" />
            </Box>

            {/* Spending Chart - Same as Desktop */}
            <Box
              bg="gray.700"
              p={5}
              borderRadius="xl"
              boxShadow="2xl"
              border="2px solid"
              borderColor="whiteAlpha.500"
            >
              <Text fontSize="md" fontWeight="bold" color="gray.200" mb={4}>
                Spending by Category
              </Text>
              <Box h="300px" bg="gray.800" p={4} borderRadius="xl" boxShadow="2xl" border="2px solid" borderColor="whiteAlpha.500">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={sortedData} layout="vertical" barSize={20} margin={{ top: 5, right: 10, bottom: 5, left: 5 }}>
                    <XAxis type="number" tick={{ fill: 'white', fontSize: 11 }} tickFormatter={(v: number) => `-$${v}`} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="name" tick={{ fill: 'white', fontSize: 11, fontWeight: 600 }} width={90} interval={0} axisLine={false} tickLine={false} />
                    <Bar dataKey="value" radius={[0, 8, 8, 0]}>
                      {sortedData.map((entry, index) => {
                        const isSelected = selectedBarIndex === index;
                        const fill = isSelected ? adjustColorBrightness(entry.color, 15) : entry.color;
                        return (
                          <Cell 
                            key={`cell-${index}`} 
                            fill={fill}
                            onClick={() => setSelectedBarIndex(isSelected ? null : index)}
                            cursor="pointer"
                            style={{
                              stroke: isSelected ? 'white' : 'none',
                              strokeWidth: isSelected ? 2 : 0,
                            }}
                          />
                        );
                      })}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </Box>
              
              {/* Selected Category Info */}
              {selectedBarIndex !== null && selectedBarIndex < sortedData.length && (
                <Box 
                  mt={4}
                  p={3} 
                  bg="gray.800"
                  borderRadius="md" 
                  border="2px solid"
                  borderColor="purple.300"
                >
                  <HStack justify="space-between">
                    <VStack align="flex-start" spacing={1}>
                      <Text fontSize="xs" color="gray.200">Category</Text>
                      <Text fontSize="sm" fontWeight="bold" color="gray.200">
                        {sortedData[selectedBarIndex].name}
                      </Text>
                    </VStack>
                    <VStack align="flex-end" spacing={1}>
                      <Text fontSize="xs" color="gray.200">Spent</Text>
                      <Text fontSize="lg" fontWeight="bold" color="red.500">
                        -${sortedData[selectedBarIndex].value}
                      </Text>
                    </VStack>
                    <VStack align="flex-end" spacing={1}>
                      <Text fontSize="xs" color="gray.200">Budget</Text>
                      <Text fontSize="md" fontWeight="semibold" color="gray.200">
                        ${sortedData[selectedBarIndex].budget}
                      </Text>
                    </VStack>
                  </HStack>
                </Box>
              )}
            </Box>
          </VStack>
        </Box>
      )}

      {/* Features */}
      <Box bg={'gray.800'} py={{ base: 12, md: 20 }}>
        <Container maxW="6xl" px={{ base: 4, md: 6 }}>
          <Heading 
            fontSize={{ base: "2xl", md: "4xl", lg: "5xl" }}
            mb={{ base: 8, md: 12 }} 
            textAlign="center"
            fontFamily="display"
            fontWeight="700"
            letterSpacing="-0.03em"
            lineHeight="1.1"
            color="white"
          >
            Everything you need to manage your finances
          </Heading>
          <SimpleGrid columns={{ base: 1, md: 2, lg: 3 }} spacing={{ base: 6, md: 10 }}>
            {features.map((feature) => (
              <Flex key={feature.title} align="flex-start" direction="row">
                <Icon as={feature.icon} boxSize={{ base: 8, md: 10 }} mr={{ base: 3, md: 4 }} color="purple.500" />
                <Box>
                  <HStack spacing={2} align="center" mb={1} flexWrap="wrap">
                    <Text 
                      fontWeight="700" 
                      fontSize={{ base: "lg", md: "xl" }}
                      fontFamily="display"
                      letterSpacing="-0.02em"
                      color="white"
                      mb={2}
                    >
                      {feature.title}
                    </Text>
                  </HStack>
                  <Text 
                    color="gray.300" 
                    fontSize={{ base: "sm", md: "md" }} 
                    lineHeight={{ base: 1.5, md: 1.6 }}
                    fontFamily="body"
                    fontWeight="400"
                  >
                    {feature.description}
                  </Text>
                </Box>
              </Flex>
            ))}
          </SimpleGrid>
        </Container>
      </Box>


      {/* Pricing */}
      <Box bg="gray.900" py={{ base: 12, md: 20 }} id="pricing">
        <Container maxW="6xl" px={{ base: 4, md: 6 }}>
          <VStack spacing={3} mb={{ base: 8, md: 12 }} textAlign="center">
            <Heading
              fontSize={{ base: "2xl", md: "4xl" }}
              fontFamily="display"
              fontWeight="700"
              letterSpacing="-0.03em"
              color="white"
            >
              Simple, transparent pricing
            </Heading>
            <Text fontSize={{ base: "md", md: "lg" }} color="gray.400">
              14-day free trial included. No credit card required.
            </Text>
          </VStack>
          <Pricing is_signup />
        </Container>
      </Box>

      <Footer />
    </Box>
  );

}