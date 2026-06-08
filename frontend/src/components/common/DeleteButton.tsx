import { IconButton } from "@chakra-ui/react";
import { faTrash } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";

export default function DeleteButton({ onClick, label, size = "md" }: { onClick: () => void, label: string, size?: any }) {
  return (
    <IconButton
      aria-label={label}
      icon={<FontAwesomeIcon icon={faTrash} />}
      size={size}
      colorScheme="red"
      variant="ghost"
      onClick={onClick}
      _hover={{
        bg: 'red.50',
        _dark: {
          bg: 'red.900',
        },
      }}
    />
  );
}
