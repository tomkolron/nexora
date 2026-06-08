import { faPen } from "@fortawesome/free-solid-svg-icons";

import { IconButton } from "@chakra-ui/react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";

export default function EditButton({ onClick, size = "md" }: { onClick: () => void, size?: any }) {
  return (
        <IconButton
        aria-label="Edit button"
        icon={<FontAwesomeIcon icon={faPen} />}
        size={size}
        colorScheme="blue"
        variant="ghost"
        onClick={onClick}
        _hover={{
            bg: 'blue.50',
            _dark: {
            bg: 'blue.900',
            },
        }}
        />
  );
}