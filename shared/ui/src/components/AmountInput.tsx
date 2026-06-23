'use client';

import { useState, useEffect } from 'react';
import { Input, Button, HStack, Text, useColorModeValue } from '@chakra-ui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowUp, faArrowDown } from '@fortawesome/free-solid-svg-icons';

type AmountInputProps = {
  value: number;
  onChange: (amount: number) => void;
  placeholder?: string;
  size?: 'sm' | 'md' | 'lg';
  isRequired?: boolean;
  label?: string;
};

export default function AmountInput({ 
  value, 
  onChange, 
  placeholder = "0.00", 
  size = "md",
  isRequired = false,
  label
}: AmountInputProps) {
  const [inputValue, setInputValue] = useState('');
  const [isIncome, setIsIncome] = useState(true);
  
  const bgColor = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.300', 'gray.600');
  const incomeColor = useColorModeValue('green.500', 'green.400');
  const expenseColor = useColorModeValue('red.500', 'red.400');
  const buttonBg = useColorModeValue('gray.50', 'gray.700');
  const buttonHoverBg = useColorModeValue('gray.100', 'gray.600');

  // Initialize input value and income state from prop value
  useEffect(() => {
    if (value !== 0) {
      setInputValue(Math.abs(value).toString());
      setIsIncome(value > 0);
    } else {
      setInputValue('');
      setIsIncome(true);
    }
  }, [value]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    setInputValue(newValue);
    
    if (newValue === '') {
      onChange(0);
      return;
    }
    
    const numericValue = parseFloat(newValue);
    if (!isNaN(numericValue)) {
      onChange(isIncome ? numericValue : -numericValue);
    }
  };

  const handleTypeToggle = () => {
    const newIsIncome = !isIncome;
    setIsIncome(newIsIncome);
    
    if (inputValue !== '') {
      const numericValue = parseFloat(inputValue);
      if (!isNaN(numericValue)) {
        onChange(newIsIncome ? numericValue : -numericValue);
      }
    }
  };

  const formatDisplayValue = (val: string) => {
    if (val === '') return '';
    const num = parseFloat(val);
    if (isNaN(num)) return val;
    return num.toFixed(2);
  };

  return (
    <HStack spacing={2} align="stretch" w="full">
      <Input
        value={inputValue}
        onChange={handleInputChange}
        placeholder={placeholder}
        size={size}
        type="number"
        step="0.01"
        min="0"
        isRequired={isRequired}
        bg={bgColor}
        borderColor={borderColor}
        _focus={{
          borderColor: isIncome ? incomeColor : expenseColor,
          boxShadow: `0 0 0 1px ${isIncome ? incomeColor : expenseColor}`
        }}
        _hover={{
          borderColor: isIncome ? incomeColor : expenseColor
        }}
      />
      <Button
        onClick={handleTypeToggle}
        size={size}
        bg={isIncome ? incomeColor : expenseColor}
        color="white"
        _hover={{
          bg: isIncome ? useColorModeValue('green.600', 'green.500') : useColorModeValue('red.600', 'red.500'),
          transform: 'scale(1.05)'
        }}
        _active={{
          transform: 'scale(0.95)'
        }}
        transition="all 0.2s"
        w="140px"
        fontWeight="semibold"
        leftIcon={<FontAwesomeIcon icon={isIncome ? faArrowUp : faArrowDown} />}
      >
        {isIncome ? 'Income' : 'Spending'}
      </Button>
    </HStack>
  );
}
