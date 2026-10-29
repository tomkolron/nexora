import { Box, VStack, Text } from "@chakra-ui/react";

export default function LoadingScreen() {
  return (
      <Box 
        bg="gray.50" 
        minH="100vh" 
        w="100vw"
        position="relative"
        left="50%"
        right="50%"
        ml="-50vw"
        mr="-50vw"
        top="-30px"
        p={0}
        display="flex"
        alignItems="center"
        justifyContent="center"
      >
        <VStack spacing={4}>
          <Box
            w={16}
            h={16}
            bg="purple.500"
            borderRadius="lg"
            display="flex"
            alignItems="center"
            justifyContent="center"
            animation="pulse 2s infinite"
          >
            <Text color="white" fontSize="2xl" fontWeight="semibold">$</Text>
          </Box>
          <Text color="gray.600" fontSize="lg">Loading Track Budget...</Text>
        </VStack>
      </Box>
  )
}