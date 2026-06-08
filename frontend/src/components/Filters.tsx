'use client';

import { useCategories, useAccounts } from '@/lib/api';
import { TimePeriod, isValidTimePeriod } from '@/types';
import {
  Box,
  FormControl,
  FormLabel,
  HStack,
  VStack,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Checkbox,
  Button,
  useColorModeValue,
  useBreakpointValue,
  Flex,
  Text,
  ButtonGroup,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  SimpleGrid,
} from '@chakra-ui/react';
import { ChevronDownIcon, CalendarIcon } from '@chakra-ui/icons';
import { useState, useEffect } from 'react';
import { format, parse } from 'date-fns';
import { SingleDatepicker } from 'chakra-dayzed-datepicker';

type FiltersProps = {
  selectedCategory: string;
  onCategoryChange: (category: string) => void;
  selectedPeriod?: TimePeriod;
  onPeriodChange?: (period: TimePeriod) => void;
  selectedAccounts?: string[];
  onAccountsChange?: (accounts: string[]) => void;
  variant?: 'inline' | 'panel';
}

export default function Filters({
  selectedCategory,
  onCategoryChange,
  selectedPeriod = 'month',
  onPeriodChange,
  selectedAccounts = [],
  onAccountsChange,
  variant = 'panel',
}: FiltersProps) {
  const { categories } = useCategories();
  const { accounts } = useAccounts();
  const categoriesWithNone = [...(categories || []), { id: ',', name: 'None', color: 'gray.300' }];
  const bg = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.200', 'gray.600');
  const labelColor = useColorModeValue('gray.600', 'gray.300');
  const activeBgColor = useColorModeValue('purple.500', 'purple.400');
  const activeTextColor = useColorModeValue('white', 'white');
  const inactiveTextColor = useColorModeValue('gray.600', 'gray.300');
  const isMobile = useBreakpointValue({ base: true, md: false });

  const [selectedCategories, setSelectedCategories] = useState<string[]>(selectedCategory ? selectedCategory.split(',') : []);
  const [isCustomOpen, setIsCustomOpen] = useState(false);
  const [startDate, setStartDate] = useState<Date | null>(new Date());
  const [endDate, setEndDate] = useState<Date | null>(new Date());

  const periods: TimePeriod[] = ['today', 'week', 'month', 'year'];
  const selectedAccountsDetails = (accounts || []).filter(acc => selectedAccounts.includes(acc.id!));

  // Parse custom period and set initial dates
  useEffect(() => {
    if (selectedPeriod.includes(':')) {
      const parts = selectedPeriod.split(':');
      if (parts.length === 3) {
        try {
          const start = parse(parts[1], 'yyyy-MM-dd', new Date());
          const end = parse(parts[2], 'yyyy-MM-dd', new Date());
          setStartDate(start);
          setEndDate(end);
        } catch (error) {
          console.error('Error parsing custom date range:', error);
        }
      }
    }
  }, [selectedPeriod]);

  const handleCustomRange = () => {
    if (startDate && endDate && onPeriodChange) {
      const formattedStart = format(startDate, 'yyyy-MM-dd');
      const formattedEnd = format(endDate, 'yyyy-MM-dd');
      onPeriodChange(`custom:${formattedStart}:${formattedEnd}`);
      setIsCustomOpen(false);
    }
  };

  const isCustomSelected = selectedPeriod.includes(':');

  const getCustomButtonText = () => {
    if (!isCustomSelected) return 'Custom';
    const parts = selectedPeriod.split(':');
    if (parts.length === 3) {
      const start = parse(parts[1], 'yyyy-MM-dd', new Date());
      const end = parse(parts[2], 'yyyy-MM-dd', new Date());
      return isMobile 
        ? `${format(start, 'M/d')}-${format(end, 'M/d')}`
        : `${format(start, 'MMM d')} - ${format(end, 'MMM d')}`;
    }
    return 'Custom';
  };

  // Helper to get category name by ID
  const getCategoryNameById = (id: string) => categoriesWithNone?.find(cat => cat.id === id)?.name || id;

  const selectedSummaries = selectedCategories
    .map(id => categoriesWithNone.find(c => c.id === id))
    .filter(Boolean) as { id: string; name: string; color?: string }[];

  // Time Range Selector
  const timeRangeSelector = onPeriodChange ? (
    <Box w="100%" overflow="visible">
      <Flex gap={{ base: 1.5, md: 2 }} flexWrap="wrap" w="100%" justify="space-between">
        {periods.map((period) => (
          <Button
            key={period}
            onClick={() => onPeriodChange(period)}
            bg={selectedPeriod === period ? activeBgColor : 'transparent'}
            color={selectedPeriod === period ? activeTextColor : inactiveTextColor}
            borderColor={borderColor}
            variant="outline"
            _hover={{
              bg: selectedPeriod === period ? activeBgColor : 'gray.100',
            }}
            fontSize={{ base: 'xs', md: 'sm' }}
            px={{ base: 1.5, md: 4 }}
            size={{ base: 'xs', md: 'sm' }}
            flex={{ base: '1 1 calc(20% - 6px)', md: '0 1 auto' }}
            minW={{ base: '0', md: 'auto' }}
            maxW={{ base: 'calc(40% - 6px)', md: 'none' }}
          >
            {period.charAt(0).toUpperCase() + period.slice(1)}
          </Button>
        ))}
        <Popover
          isOpen={isCustomOpen}
          onClose={() => setIsCustomOpen(false)}
          placement={isMobile ? 'bottom' : 'bottom-start'}
          closeOnBlur={true}
        >
          <PopoverTrigger>
            <Button
              onClick={() => setIsCustomOpen(!isCustomOpen)}
              bg={isCustomSelected ? activeBgColor : 'transparent'}
              color={isCustomSelected ? activeTextColor : inactiveTextColor}
              borderColor={borderColor}
              variant="outline"
              leftIcon={isMobile ? undefined : <CalendarIcon />}
              _hover={{
                bg: isCustomSelected ? activeBgColor : 'gray.100',
              }}
              fontSize={{ base: 'xs', md: 'sm' }}
              px={{ base: 1.5, md: 4 }}
              size={{ base: 'xs', md: 'sm' }}
              flex={{ base: '1 1 calc(20% - 6px)', md: '0 1 auto' }}
              minW={{ base: '0', md: 'auto' }}
              maxW={{ base: 'calc(20% - 6px)', md: 'none' }}
            >
              {isMobile ? (isCustomSelected ? '📅' : 'Date') : getCustomButtonText()}
            </Button>
          </PopoverTrigger>
          <PopoverContent w={{ base: "90vw", md: "auto" }} maxW={{ base: "90vw", md: "400px" }}>
            <PopoverBody p={{ base: 3, md: 4 }}>
              <VStack spacing={{ base: 2, md: 3 }} align="stretch">
                <Text fontWeight="medium" fontSize={{ base: "sm", md: "md" }}>Select Date Range</Text>
                <SimpleGrid columns={{ base: 1, md: 2 }} spacing={{ base: 2, md: 3 }}>
                  <Box>
                    <Text fontSize="xs" mb={1}>Start Date</Text>
                    <SingleDatepicker
                      name="start-date"
                      date={startDate ?? new Date()}
                      onDateChange={setStartDate}
                      propsConfigs={{
                        dateNavBtnProps: {
                          colorScheme: "purple",
                          variant: "outline",
                          size: "xs",
                        },
                        dayOfMonthBtnProps: {
                          defaultBtnProps: {
                            borderColor: borderColor,
                            _hover: { background: "purple.100" },
                            fontSize: "xs",
                            h: "28px",
                            minW: "28px",
                          },
                          selectedBtnProps: {
                            background: "purple.500",
                            color: "white",
                            fontSize: "xs",
                            h: "28px",
                            minW: "28px",
                          },
                        },
                      }}
                    />
                  </Box>
                  <Box>
                    <Text fontSize="xs" mb={1}>End Date</Text>
                    <SingleDatepicker
                      name="end-date"
                      date={endDate ?? new Date()}
                      onDateChange={setEndDate}
                      propsConfigs={{
                        dateNavBtnProps: {
                          colorScheme: "purple",
                          variant: "outline",
                          size: "xs",
                        },
                        dayOfMonthBtnProps: {
                          defaultBtnProps: {
                            borderColor: borderColor,
                            _hover: { background: "purple.100" },
                            fontSize: "xs",
                            h: "28px",
                            minW: "28px",
                          },
                          selectedBtnProps: {
                            background: "purple.500",
                            color: "white",
                            fontSize: "xs",
                            h: "28px",
                            minW: "28px",
                          },
                        },
                      }}
                    />
                  </Box>
                </SimpleGrid>
                <Button colorScheme="purple" onClick={handleCustomRange} size="sm" w="100%">
                  Apply Range
                </Button>
              </VStack>
            </PopoverBody>
          </PopoverContent>
        </Popover>
      </Flex>
    </Box>
  ) : null;

  // Category Filter
  const categoryFilter = (
    <Menu closeOnSelect={false}>
      <MenuButton 
        as={Button} 
        rightIcon={<ChevronDownIcon />} 
        size={{ base: 'xs', md: 'sm' }}
        w="100%"
        maxW="100%"
      >
        {selectedCategories.length === 0 ? (
          isMobile ? 'All' : 'All Categories'
        ) : (
          <Flex align="center" justify="space-between" w="100%" overflow="hidden">
            <HStack spacing={isMobile ? 1 : 2} align="center" flex={1} overflow="hidden">
              {selectedSummaries.slice(0, 1).map(cat => (
                <HStack key={cat.id} spacing={1} overflow="hidden" flexShrink={0}>
                  <Box w="8px" h="8px" borderRadius="full" bg={cat.color || 'gray.300'} border="1px solid #ccc" flexShrink={0} />
                  <Text noOfLines={1} maxW={isMobile ? "50px" : "70px"} fontSize={{ base: 'xs', md: 'sm' }}>{cat.name}</Text>
                </HStack>
              ))}
              {selectedSummaries.length > 1 && (
                <Text flexShrink={0} fontSize={{ base: 'xs', md: 'sm' }}>+{selectedSummaries.length - 1}</Text>
              )}
            </HStack>
          </Flex>
        )}
      </MenuButton>
      <MenuList maxH="240px" overflowY="auto" w={{ base: "calc(100vw - 32px)", md: "auto" }} maxW={{ base: "calc(100vw - 32px)", md: "400px" }}>
        <Box 
          key="all" 
          onClick={e => {
            e.stopPropagation();
            setSelectedCategories([]);
            onCategoryChange('');
          }}
          px={3}
          py={2}
          cursor="pointer"
          _hover={{ bg: 'gray.900' }}
        >
          <Checkbox isChecked={selectedCategories.length === 0} mr={2}>
            <Text>All</Text>
          </Checkbox>
        </Box>
        {categoriesWithNone?.map((category) => {
          const isChecked = selectedCategories.includes(category.id);
          return (
            <Box 
              key={category.id} 
              onClick={e => e.stopPropagation()}
              px={3}
              py={2}
              cursor="pointer"
              _hover={{ bg: 'gray.900' }}
            >
              <Checkbox
                isChecked={isChecked}
                onChange={e => {
                  let newSelected: string[];
                  if (e.target.checked) {
                    newSelected = [...selectedCategories, category.id];
                  } else {
                    newSelected = selectedCategories.filter(c => c !== category.id);
                  }
                  newSelected = Array.from(new Set(newSelected));
                  if (newSelected.length === 0) {
                    setSelectedCategories([]);
                    onCategoryChange('');
                  } else {
                    setSelectedCategories(newSelected);
                    onCategoryChange(newSelected.join(','));
                  }
                }}
                mr={2}
              >
                <Flex align="center">
                  <Box w="16px" h="16px" borderRadius="full" bg={(category as { color?: string }).color || 'gray.300'} mr={2} border="1px solid #ccc" />
                  <Text>{category.name}</Text>
                </Flex>
              </Checkbox>
            </Box>
          );
        })}
      </MenuList>
    </Menu>
  );

  // Accounts Filter
  const accountsFilter = onAccountsChange ? (
    <Menu closeOnSelect={false}>
      <MenuButton 
        as={Button} 
        rightIcon={<ChevronDownIcon />} 
        size={{ base: 'xs', md: 'sm' }}
        w="100%"
        maxW="100%"
      >
        {selectedAccounts.length === 0 ? (
          isMobile ? 'All' : 'All Accounts'
        ) : (
          <Flex align="center" justify="space-between" w="100%" overflow="hidden">
            <HStack spacing={isMobile ? 1 : 2} align="center" flex={1} overflow="hidden">
              {selectedAccountsDetails.slice(0, 1).map(acc => (
                <HStack key={acc.id} spacing={1} overflow="hidden" flexShrink={0}>
                  <Box w="8px" h="8px" borderRadius="full" bg={acc.color || 'gray.300'} border="1px solid #ccc" flexShrink={0} />
                  <Text noOfLines={1} maxW={isMobile ? "50px" : "70px"} fontSize={{ base: 'xs', md: 'sm' }}>{acc.name}</Text>
                </HStack>
              ))}
              {selectedAccountsDetails.length > 1 && (
                <Text flexShrink={0} fontSize={{ base: 'xs', md: 'sm' }}>+{selectedAccountsDetails.length - 1}</Text>
              )}
            </HStack>
          </Flex>
        )}
      </MenuButton>
      <MenuList maxH="240px" overflowY="auto" w={{ base: "calc(100vw - 32px)", md: "auto" }} maxW={{ base: "calc(100vw - 32px)", md: "400px" }}>
        <Box 
          key="all" 
          onClick={() => onAccountsChange([])}
          px={3}
          py={2}
          cursor="pointer"
          _hover={{ bg: 'gray.900' }}
        >
          <Checkbox isChecked={selectedAccounts.length === 0} mr={2}>
            <Text>All</Text>
          </Checkbox>
        </Box>
        {accounts?.map((acc) => {
          const isChecked = selectedAccounts.includes(acc.id!);
          return (
            <Box 
              key={acc.id} 
              onClick={e => e.stopPropagation()}
              px={3}
              py={2}
              cursor="pointer"
              _hover={{ bg: 'gray.900' }}
            >
              <Checkbox
                isChecked={isChecked}
                onChange={() => {
                  const newSelected = isChecked 
                    ? selectedAccounts.filter(id => id !== acc.id)
                    : [...selectedAccounts, acc.id!];
                  onAccountsChange(newSelected);
                }}
                mr={2}
              >
                <Flex align="center">
                  <Box w="12px" h="12px" borderRadius="full" bg={acc.color || 'gray.300'} mr={2} border="1px solid #ccc" />
                  <Text>{acc.name}</Text>
                </Flex>
              </Checkbox>
            </Box>
          );
        })}
      </MenuList>
    </Menu>
  ) : null;

  if (variant === 'inline') {
    return (
      <Box w="100%" overflow="visible" px={{ base: 0, md: 0 }}>
        <VStack spacing={2} align="stretch" w="100%">
          {timeRangeSelector}
          <Flex 
            gap={2} 
            w="100%" 
            flexDirection={{ base: 'column', md: 'row' }}
            align="stretch"
          >
            <Box flex="1" minW={{ base: '100%', md: '0' }} overflow="hidden">
              {categoryFilter}
            </Box>
            {accountsFilter && (
              <Box flex="1" minW={{ base: '100%', md: '0' }} overflow="hidden">
                {accountsFilter}
              </Box>
            )}
          </Flex>
        </VStack>
      </Box>
    );
  }

  return (
    <Box 
      w="100%"
      bg={bg}
      p={{ base: 2, md: 3 }} 
      borderRadius="xl" 
      boxShadow="sm"
      border="1px solid"
      borderColor={borderColor}
      overflow="hidden"
    >
      <VStack spacing={3} align="stretch" w="100%">
        {timeRangeSelector && (
          <FormControl>
            <FormLabel color={labelColor} fontSize="sm" mb={1}>
              Time Period
            </FormLabel>
            {timeRangeSelector}
          </FormControl>
        )}
        <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3} w="100%">
          <FormControl overflow="hidden">
            <FormLabel color={labelColor} fontSize="sm" mb={1}>
              Category
            </FormLabel>
            {categoryFilter}
          </FormControl>
          {accountsFilter && (
            <FormControl overflow="hidden">
              <FormLabel color={labelColor} fontSize="sm" mb={1}>
                Account
              </FormLabel>
              {accountsFilter}
            </FormControl>
          )}
        </SimpleGrid>
      </VStack>
    </Box>
  );
} 
