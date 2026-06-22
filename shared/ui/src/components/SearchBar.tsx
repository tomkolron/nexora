import { Input, InputProps } from '@chakra-ui/react';
import React from 'react';

interface SearchBarProps extends Omit<InputProps, 'onChange'> {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

const SearchBar: React.FC<SearchBarProps> = ({ value, onChange, placeholder = 'Search...', ...props }) => (
  <Input
    value={value}
    borderColor="gray.600"
    borderRadius="xl"
    onChange={e => onChange(e.target.value)}
    placeholder={placeholder}
    size="md"
    {...props}
  />
);

export default SearchBar; 