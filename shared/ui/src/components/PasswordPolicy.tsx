import { Box, Text, List, ListItem, ListIcon, useColorModeValue } from '@chakra-ui/react';
import { FaCheck, FaTimes } from 'react-icons/fa';

interface PasswordPolicyProps {
  password: string;
}

const validatePassword = (password: string): boolean => {
  if (!password) return false;
  
  const hasMinLength = password.length >= 8;
  const hasLowerCase = /[a-z]/.test(password);
  const hasNumbers = /\d/.test(password);
  const hasSpecialChar = /[!@#$%^&*(),.?":{}|<>]/.test(password);
  const hasNoSpaces = !/\s/.test(password);
  const hasNoCommonPatterns = !/^(password|12345678|qwerty|admin|welcome|letmein)$/i.test(password);

  return hasMinLength && hasLowerCase && hasNumbers && 
         hasSpecialChar && hasNoSpaces && hasNoCommonPatterns;
};

export default function PasswordPolicy({ password }: PasswordPolicyProps) {
  const textColor = useColorModeValue('gray.600', 'gray.400');
  const successColor = useColorModeValue('green.500', 'green.300');
  const errorColor = useColorModeValue('red.500', 'red.300');

  const requirements = [
    { 
      label: 'At least 8 characters long', 
      validate: (p: string) => p.length >= 8 
    },
    { 
      label: 'Contains at least one lowercase letter', 
      validate: (p: string) => /[a-z]/.test(p) 
    },
    { 
      label: 'Contains at least one number', 
      validate: (p: string) => /\d/.test(p) 
    },
    { 
      label: 'Contains at least one special character', 
      validate: (p: string) => /[!@#$%^&*(),.?":{}|<>]/.test(p) 
    },
  ];

  // Only show the policy if the user has started typing
  if (password.length === 0) {
    return null;
  }

  return (
    <Box mt={2}>
      <Text fontSize="sm" color={textColor} mb={2}>
        Password must meet the following requirements:
      </Text>
      <List spacing={1}>
        {requirements.map((req, index) => (
          <ListItem key={index} display="flex" alignItems="center">
            <ListIcon
              as={req.validate(password) ? FaCheck : FaTimes}
              color={req.validate(password) ? successColor : errorColor}
            />
            <Text fontSize="sm" color={textColor}>
              {req.label}
            </Text>
          </ListItem>
        ))}
      </List>
    </Box>
  );
}

export { validatePassword }; 