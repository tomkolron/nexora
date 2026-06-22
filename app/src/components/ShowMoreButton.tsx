import { Box, Button, HStack } from "@chakra-ui/react";
import { faChevronDown } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";

export default function ShowMoreButton({isOpen, setIsOpen}: {isOpen: boolean, setIsOpen: (isOpen: boolean) => void}) {
    return (
        <Button p={2} bg="gray.200" _focus={{bg: "gray.200"}} fontSize="sm" onClick={() => setIsOpen(!isOpen)}>
            <HStack color="gray.700">
                <Box>Show {isOpen ? 'less' : 'more'}</Box>
                <Box 
                    transition="transform 0.3s ease-in-out" 
                    transform={isOpen ? "rotate(180deg)" : "rotate(0deg)"}
                >
                    <FontAwesomeIcon icon={faChevronDown} />
                </Box>
            </HStack>
        </Button>
    )
}