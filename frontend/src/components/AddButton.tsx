import { Button, useColorModeValue } from "@chakra-ui/react";

type AddButtonProps = {
    onAdd: () => void;
    label: string;
    fullWidth?: boolean;
}

export default function AddButton({onAdd, label, fullWidth = true}: AddButtonProps) {
    return (
        <Button 
          bg={useColorModeValue('purple.500', 'purple.400')}
          _hover={{
            bg: useColorModeValue('purple.600', 'purple.500'),
          }}
          color='white'
          width={fullWidth ? '100%' : 'auto'}
          onClick={onAdd}
        >
          {`${label}`}
        </Button>
    )
}