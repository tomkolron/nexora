import { HStack, Link } from '@chakra-ui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faTwitter, faInstagram } from '@fortawesome/free-brands-svg-icons';

export default function SocialLink() {
  return (
        <HStack spacing={6} justify="center" mb={4}>
          <Link 
            href="https://twitter.com/trackbudgetapp" 
            target="_blank" 
            rel="noopener noreferrer"
            color="gray.600"
            _dark={{ color: 'gray.400' }}
            _hover={{ color: 'blue.400', transform: 'translateY(-2px)' }}
            transition="all 0.2s ease"
            fontSize="2xl"
            display="flex"
            alignItems="center"
            justifyContent="center"
          >
            <FontAwesomeIcon icon={faTwitter} size="2x" />
          </Link>
          <Link 
            href="https://instagram.com/trackbudgetapp" 
            target="_blank" 
            rel="noopener noreferrer"
            color="gray.600"
            _dark={{ color: 'gray.400' }}
            _hover={{ color: 'pink.400', transform: 'translateY(-2px)' }}
            transition="all 0.2s ease"
            fontSize="2xl"
            display="flex"
            alignItems="center"
            justifyContent="center"
          >
            <FontAwesomeIcon icon={faInstagram} size="2x" />
          </Link>
        </HStack>
    )
}