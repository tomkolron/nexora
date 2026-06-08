import { AddIcon } from "@chakra-ui/icons";
import { TabPanel, VStack, Text, FormLabel, FormControl, Select, Input, Button } from "@chakra-ui/react";

const BANK_TYPES = [
  { value: 'beinleumi', label: 'Bank Bein Leumi' },
  { value: 'leumi', label: 'Bank Leumi' },
  { value: 'hapoalim', label: 'Bank Hapoalim' },
  { value: 'discount', label: 'Discount Bank' },
  { value: 'mizrahi', label: 'Mizrahi Tefahot' },
  { value: 'isracard', label: 'Isracard' },
  { value: 'visaCal', label: 'Visa CAL' },
  { value: 'max', label: 'Max' },
  { value: 'leumiCard', label: 'Leumi Card' },
];

interface ConnectScraperProps {
    newBankType: string;
    setNewBankType: (bankType: string) => void;
    newAccount: string;
    setNewAccount: (account: string) => void;
    newPassword: string;
    setNewPassword: (password: string) => void;
    handleAddIntegration: () => void;
    isSubmitting: boolean;
}

export default function ConnectScraper({ newBankType, setNewBankType, newAccount, setNewAccount, newPassword, setNewPassword, handleAddIntegration, isSubmitting }: ConnectScraperProps) {
    return (
        <VStack spacing={3} w="full">
        <FormControl>
            <FormLabel fontSize="sm">Bank</FormLabel>
            <Select 
            value={newBankType} 
            onChange={e => setNewBankType(e.target.value)}
            size="sm"
            >
            {BANK_TYPES.map(bank => (
                <option key={bank.value} value={bank.value}>
                {bank.label}
                </option>
            ))}
            </Select>
        </FormControl>

        <FormControl>
            <FormLabel fontSize="sm">Account / Username</FormLabel>
            <Input 
            placeholder="Account number or username" 
            value={newAccount} 
            onChange={e => setNewAccount(e.target.value)}
            type="text"
            size="sm"
            />
        </FormControl>
        
        <FormControl>
            <FormLabel fontSize="sm">Password</FormLabel>
            <Input 
            placeholder="Password" 
            value={newPassword} 
            onChange={e => setNewPassword(e.target.value)}
            type="password"
            size="sm"
            />
        </FormControl>
        
        <Button 
            leftIcon={<AddIcon />} 
            colorScheme="purple" 
            w="full" 
            onClick={handleAddIntegration}
            isLoading={isSubmitting}
            loadingText="Connecting..."
            size="sm"
        >
            Connect Bank
        </Button>
        </VStack>
    )
}
