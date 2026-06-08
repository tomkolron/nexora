'use client';

import { Button, useColorModeValue } from '@chakra-ui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft } from '@fortawesome/free-solid-svg-icons';
import { useRouter } from 'next/navigation';

export default function BackButton() {
  const router = useRouter();
  const buttonColor = useColorModeValue('gray.600', 'gray.300');
  const hoverColor = useColorModeValue('gray.800', 'white');

  const handleGoBack = () => {
    router.back();
  };

  return (
    <Button
      variant="ghost"
      leftIcon={<FontAwesomeIcon icon={faArrowLeft} />}
      onClick={handleGoBack}
      color={buttonColor}
      _hover={{ 
        color: hoverColor,
        bg: useColorModeValue('gray.100', 'gray.700')
      }}
      size="sm"
      mb={4}
    >
      Back
    </Button>
  );
}
