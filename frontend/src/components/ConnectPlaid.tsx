import { TabPanel, VStack, Text } from "@chakra-ui/react";
import PlaidLink from './PlaidLink';

interface ConnectPlaidProps {
    accountId: string;
    accountName: string;
    country: string;
    onClose: () => void;
}

export default function ConnectPlaid({ accountId, accountName, country, onClose }: ConnectPlaidProps) {
    return (
        <VStack spacing={4} align="stretch">
        <Text fontSize="sm" color="gray.200">
            Connect your bank account securely with Plaid. This will open in a new window.
        </Text>

        <PlaidLink 
            onGetName={() => accountName}
            accountId={accountId}
            onSuccess={onClose}
            country={country}
        />
        </VStack>
    )
}