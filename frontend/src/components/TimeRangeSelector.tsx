import { TimePeriod } from '@/types';
import {
  Box,
  Button,
  ButtonGroup,
  useColorModeValue,
  useBreakpointValue,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  VStack,
  HStack,
  Text,
} from '@chakra-ui/react';
import { useState, useEffect } from 'react';
import { format, parse } from 'date-fns';
import { CalendarIcon } from '@chakra-ui/icons';
import { SingleDatepicker } from 'chakra-dayzed-datepicker';

type TimeRangeSelectorProps = {
  selectedPeriod: TimePeriod;
  onPeriodChange: (period: TimePeriod) => void; };

export default function TimeRangeSelector({ selectedPeriod, onPeriodChange }: TimeRangeSelectorProps) {
  const bgColor = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.200', 'gray.700');
  const activeBgColor = useColorModeValue('purple.500', 'purple.400');
  const activeTextColor = useColorModeValue('white', 'white');
  const inactiveTextColor = useColorModeValue('gray.600', 'gray.300');
  const isMobile = useBreakpointValue({ base: true, md: false });
  const [isCustomOpen, setIsCustomOpen] = useState(false);
  const [startDate, setStartDate] = useState<Date | null>(new Date());
  const [endDate, setEndDate] = useState<Date | null>(new Date());

  const periods: TimePeriod[] = ['today', 'week', 'month', 'year'];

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
    if (startDate && endDate) {
      const formattedStart = format(startDate, 'yyyy-MM-dd');
      const formattedEnd = format(endDate, 'yyyy-MM-dd');
      onPeriodChange(`custom:${formattedStart}:${formattedEnd}`);
      setIsCustomOpen(false);
    }
  };

  const isCustomSelected = selectedPeriod.includes(':');

  // Generate custom button text
  const getCustomButtonText = () => {
    // If custom period is selected, parse and display the date range
    if (isCustomSelected) {
      try {
        const parts = selectedPeriod.split(':');
        if (parts.length === 3) {
          const start = parse(parts[1], 'yyyy-MM-dd', new Date());
          const end = parse(parts[2], 'yyyy-MM-dd', new Date());
          const startFormatted = format(start, 'MMM d');
          const endFormatted = format(end, 'MMM d');
          return `${startFormatted} - ${endFormatted}`;
        }
      } catch (error) {
        console.error('Error formatting custom date range:', error);
      }
    }
    
    // If not selected but we have valid dates, show the date range
    if (startDate && endDate) {
      try {
        const startFormatted = format(startDate, 'MMM d');
        const endFormatted = format(endDate, 'MMM d');
        return `${startFormatted} - ${endFormatted}`;
      } catch (error) {
        console.error('Error formatting date range:', error);
      }
    }
    
    return 'Custom';
  };

  return (
      <>
        {isMobile ? (
          <>
            <Box
              w="100%"
              borderWidth="1px"
              borderColor={borderColor}
              borderRadius="lg"
              overflow="hidden"
            >
              <Box
                display="grid"
                gridTemplateColumns="repeat(2, 1fr)"
                gap={0}
                w="100%"
              >
                {periods.map((period, idx) => {
                  const showRightDivider = idx % 2 === 0; // left column
                  const showBottomDivider = idx < 2; // top row
                  return (
                    <Button
                      key={period}
                      onClick={() => onPeriodChange(period)}
                      bg={selectedPeriod === period ? activeBgColor : 'transparent'}
                      color={selectedPeriod === period ? activeTextColor : inactiveTextColor}
                      _hover={{
                        bg: selectedPeriod === period ? activeBgColor : useColorModeValue('gray.100', 'gray.700'),
                      }}
                      fontSize="xs"
                      px={3}
                      py={3}
                      borderRadius={0}
                      borderRightWidth={showRightDivider ? '1px' : 0}
                      borderBottomWidth={showBottomDivider ? '1px' : 0}
                      borderColor={borderColor}
                    >
                      {period.charAt(0).toUpperCase() + period.slice(1)}
                    </Button>
                  );
                })}
              </Box>
            </Box>
            <Box mt={2} w="100%">
              <Popover
                isOpen={isCustomOpen}
                onClose={() => setIsCustomOpen(false)}
                placement="bottom-end"
              >
                <PopoverTrigger>
                  <Button
                    onClick={() => setIsCustomOpen(true)}
                    colorScheme={isCustomSelected ? 'blue' : 'gray'}
                    variant={isCustomSelected ? 'solid' : 'outline'}
                    leftIcon={<CalendarIcon />}
                    w="100%"
                    fontSize="xs"
                    px={2}
                    py={2}
                  >
                    {getCustomButtonText()}
                  </Button>
                </PopoverTrigger>
                <PopoverContent 
                  p={2}
                  bg={bgColor} 
                  borderColor={borderColor}
                  w={{ base: '100vw', md: 'auto' }}
                  maxW={{ base: '95vw', md: 'sm' }}
                  left={{ base: '-4', md: 'auto' }}
                >
                  <PopoverBody>
                    <VStack spacing={4} align="stretch">
                      <Text color={activeTextColor} fontWeight="medium">Select Date Range</Text>
                      <Box w="100%">
                        <Box as={HStack} spacing={4} w="100%" flexDir={{ base: 'column', md: 'row' }}>
                          <Box flex={1} w="100%">
                            <Text fontSize="sm" mb={1} color={activeTextColor}>Start Date</Text>
                            <SingleDatepicker
                              name="start-date"
                              date={startDate ?? new Date()}
                              onDateChange={setStartDate}
                              propsConfigs={{
                                dateNavBtnProps: {
                                  colorScheme: "purple",
                                  variant: "outline",
                                },
                                dayOfMonthBtnProps: {
                                  defaultBtnProps: {
                                    borderColor: borderColor,
                                    _hover: {
                                      background: "purple.100",
                                    },
                                  },
                                  selectedBtnProps: {
                                    background: "purple.500",
                                    color: "white",
                                  },
                                },
                              }}
                            />
                          </Box>
                          <Box flex={1} w="100%">
                            <Text fontSize="sm" mb={1} color={activeTextColor}>End Date</Text>
                            <SingleDatepicker
                              name="end-date"
                              date={endDate ?? new Date()}
                              onDateChange={setEndDate}
                              propsConfigs={{
                                dateNavBtnProps: {
                                  colorScheme: "purple",
                                  variant: "outline",
                                },
                                dayOfMonthBtnProps: {
                                  defaultBtnProps: {
                                    borderColor: borderColor,
                                    _hover: {
                                      background: "purple.100",
                                    },
                                  },
                                  selectedBtnProps: {
                                    background: "purple.500",
                                    color: "white",
                                  },
                                },
                              }}
                            />
                          </Box>
                        </Box>
                      </Box>
                      <Button
                        colorScheme="purple"
                        onClick={handleCustomRange}
                        isDisabled={!startDate || !endDate}
                        w={{ base: '100%', md: 'auto' }}
                      >
                        Apply Range
                      </Button>
                    </VStack>
                  </PopoverBody>
                </PopoverContent>
              </Popover>
            </Box>
          </>
        ) : (
          <ButtonGroup
            isAttached
            variant="outline"
            w="100%"
            justifyContent="center"
            display="flex"
            flexWrap={{ base: 'wrap', md: 'nowrap' }}
            spacing={{ base: 1, md: 2 }}
            size={{ base: 'sm', md: 'md' }}
          >
            {periods.map((period) => (
              <Button
                key={period}
                onClick={() => onPeriodChange(period)}
                bg={selectedPeriod === period ? activeBgColor : 'transparent'}
                color={selectedPeriod === period ? activeTextColor : inactiveTextColor}
                _hover={{
                  bg: selectedPeriod === period ? activeBgColor : useColorModeValue('gray.100', 'gray.700'),
                }}
                flex={{ base: '1 1 40%', md: 1 }}
                minW={{ base: '40%', md: 'auto' }}
                fontSize={{ base: 'xs', md: 'md' }}
                px={{ base: 1, md: 4 }}
                py={{ base: 1, md: 2 }}
              >
                {period.charAt(0).toUpperCase() + period.slice(1)}
              </Button>
            ))}
            <Popover
              isOpen={isCustomOpen}
              onClose={() => setIsCustomOpen(false)}
              placement="bottom-end"
            >
              <PopoverTrigger>
                <Button
                  onClick={() => setIsCustomOpen(true)}
                  colorScheme={isCustomSelected ? 'blue' : 'gray'}
                  variant={isCustomSelected ? 'solid' : 'outline'}
                  leftIcon={<CalendarIcon />}
                  flex={{ base: '1 1 40%', md: 1 }}
                  minW={{ base: '40%', md: 'auto' }}
                  fontSize={{ base: 'xs', md: 'md' }}
                  px={{ base: 1, md: 4 }}
                  py={{ base: 1, md: 2 }}
                >
                  {getCustomButtonText()}
                </Button>
              </PopoverTrigger>
              <PopoverContent 
                p={{ base: 2, md: 4 }}
                bg={bgColor} 
                borderColor={borderColor}
                w={{ base: '100vw', md: 'auto' }}
                maxW={{ base: '95vw', md: 'sm' }}
                left={{ base: '-4', md: 'auto' }}
              >
                <PopoverBody>
                  <VStack spacing={4} align="stretch">
                    <Text color={activeTextColor} fontWeight="medium">Select Date Range</Text>
                    <Box w="100%">
                      <Box as={HStack} spacing={4} w="100%" flexDir={{ base: 'column', md: 'row' }}>
                        <Box flex={1} w="100%">
                          <Text fontSize="sm" mb={1} color={activeTextColor}>Start Date</Text>
                          <SingleDatepicker
                            name="start-date"
                            date={startDate ?? new Date()}
                            onDateChange={setStartDate}
                            propsConfigs={{
                              dateNavBtnProps: {
                                colorScheme: "purple",
                                variant: "outline",
                              },
                              dayOfMonthBtnProps: {
                                defaultBtnProps: {
                                  borderColor: borderColor,
                                  _hover: {
                                    background: "purple.100",
                                  },
                                },
                                selectedBtnProps: {
                                  background: "purple.500",
                                  color: "white",
                                },
                              },
                            }}
                          />
                        </Box>
                        <Box flex={1} w="100%">
                          <Text fontSize="sm" mb={1} color={activeTextColor}>End Date</Text>
                          <SingleDatepicker
                            name="end-date"
                            date={endDate ?? new Date()}
                            onDateChange={setEndDate}
                            propsConfigs={{
                              dateNavBtnProps: {
                                colorScheme: "purple",
                                variant: "outline",
                              },
                              dayOfMonthBtnProps: {
                                defaultBtnProps: {
                                  borderColor: borderColor,
                                  _hover: {
                                    background: "purple.100",
                                  },
                                },
                                selectedBtnProps: {
                                  background: "purple.500",
                                  color: "white",
                                },
                              },
                            }}
                          />
                        </Box>
                      </Box>
                    </Box>
                    <Button
                      colorScheme="purple"
                      onClick={handleCustomRange}
                      isDisabled={!startDate || !endDate}
                      w={{ base: '100%', md: 'auto' }}
                    >
                      Apply Range
                    </Button>
                  </VStack>
                </PopoverBody>
              </PopoverContent>
            </Popover>
          </ButtonGroup>
        )}
      </>
  );
} 