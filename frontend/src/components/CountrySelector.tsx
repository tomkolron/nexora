'use client';
import {
  Box,
  FormControl,
  FormLabel,
  Input,
  InputGroup,
  InputLeftElement,
  Button,
  Text,
  HStack,
  List,
  ListItem,
  useToast,
} from '@chakra-ui/react';
import { SearchIcon } from '@chakra-ui/icons';
import { useState, useMemo } from 'react';
import { COUNTRIES, CountryCode } from '@/lib/constants';
import { updateUser } from '@/lib/api';
import { mutate } from 'swr';

interface CountrySelectorProps {
  selectedCountry: CountryCode;
  onCountryChange: (country: CountryCode) => void;
  userId?: string;
  showLabel?: boolean;
  label?: string;
  placeholder?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'default' | 'compact';
}

export default function CountrySelector({
  selectedCountry,
  onCountryChange,
  userId,
  showLabel = true,
  label = 'Country',
  placeholder = 'Search countries...',
  size = 'md',
  variant = 'default',
}: CountrySelectorProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const toast = useToast();

  // Filter countries based on search term
  const filteredCountries = useMemo(() => {
    if (!searchTerm) return COUNTRIES;
    return COUNTRIES.filter(country => 
      country.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      country.code.toLowerCase().includes(searchTerm.toLowerCase())
    );
  }, [searchTerm]);

  const selectedCountryData = COUNTRIES.find(c => c.code === selectedCountry);

  const handleCountrySelect = async (countryCode: CountryCode) => {
    onCountryChange(countryCode);
    setIsSearchOpen(false);
    setSearchTerm('');

    // Update user's country in database if userId is provided
    if (userId) {
      try {
        await updateUser({
          id: userId,
          name: null,
          email: null,
          password: null,
          country: countryCode,
        });
        
        // Invalidate the user cache to trigger a refetch
        await mutate('/users/me');
        
        toast({
          title: 'Country updated',
          description: 'Your country preference has been saved',
          status: 'success',
          duration: 3000,
          isClosable: true,
        });
      } catch (error: any) {
        toast({
          title: 'Error',
          description: 'Failed to update country preference',
          status: 'error',
          duration: 3000,
          isClosable: true,
        });
      }
    }
  };

  const inputSize = size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : 'md';
  const padding = size === 'sm' ? 2 : size === 'lg' ? 4 : 3;

  return (
    <FormControl>
      {showLabel && (
        <FormLabel fontSize={size === 'sm' ? 'sm' : 'md'} mb={2}>
          {label}
        </FormLabel>
      )}
      
      {!isSearchOpen && selectedCountryData ? (
        <Box
          p={padding}
          bg="gray.800"
          borderRadius="md"
          border="1px solid"
          borderColor="purple.200"
          cursor="pointer"
          onClick={() => {
            setIsSearchOpen(true);
            setSearchTerm('');
          }}
          _hover={{ bg: "gray.700" }}
        >
          <HStack justify="space-between">
            <HStack>
              <Text fontSize={size === 'sm' ? 'md' : size === 'lg' ? 'xl' : 'lg'}>
                {selectedCountryData.flag}
              </Text>
              <Text 
                fontWeight="medium" 
                fontSize={size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : 'md'}
              >
                {selectedCountryData.name}
              </Text>
              <Text 
                fontSize={size === 'sm' ? 'xs' : 'sm'} 
                color="gray.400"
              >
                ({selectedCountryData.code})
              </Text>
            </HStack>
            {variant === 'default' && (
              <Text fontSize="sm" color="gray.400">Click to change</Text>
            )}
          </HStack>
        </Box>
      ) : (
        <InputGroup>
          <InputLeftElement pointerEvents="none">
            <SearchIcon color="gray.300" />
          </InputLeftElement>
          <Input
            placeholder={placeholder}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onFocus={() => setIsSearchOpen(true)}
            onBlur={() => setTimeout(() => setIsSearchOpen(false), 200)}
            size={inputSize}
          />
        </InputGroup>
      )}

      {isSearchOpen && (
        <Box
          maxH="200px"
          overflowY="auto"
          border="1px solid"
          borderColor="gray.200"
          borderRadius="md"
          position="relative"
          zIndex={10}
          mt={1}
        >
          <List spacing={0}>
            {filteredCountries.map((countryOption) => (
              <ListItem
                bg="gray.800"
                key={countryOption.code}
                p={padding}
                cursor="pointer"
                _hover={{ bg: "gray.700" }}
                onClick={() => handleCountrySelect(countryOption.code)}
              >
                <HStack>
                  <Text fontSize={size === 'sm' ? 'md' : size === 'lg' ? 'xl' : 'lg'}>
                    {countryOption.flag}
                  </Text>
                  <Text fontSize={size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : 'md'}>
                    {countryOption.name}
                  </Text>
                  <Text fontSize={size === 'sm' ? 'xs' : 'sm'} color="gray.400">
                    ({countryOption.code})
                  </Text>
                </HStack>
              </ListItem>
            ))}
          </List>
        </Box>
      )}
    </FormControl>
  );
}
