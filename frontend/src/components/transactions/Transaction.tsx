import { Transaction as TransactionType, TransactionData, CategoryData } from '@/types';
import {
  Box,
  Text,
  Badge,
  HStack,
  useColorModeValue,
  VStack,
  Collapse,
  Button,
  Tooltip,
  Checkbox,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  MenuDivider,
  IconButton,
  useToast,
} from '@chakra-ui/react';
import MoneyText from '../MoneyText';
import { useDisclosure } from '@chakra-ui/react';
import { useSWRConfig } from 'swr';
import { useBulkUpdateTransaction, createCategoryRegexRule } from '@/lib/api';
import EntityForm from '../common/EntityForm';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { SplitRequest } from '@/types';
import { faChevronDown, faChevronUp, faEllipsisV } from '@fortawesome/free-solid-svg-icons';

type TransactionProps = {
  transaction: TransactionType;
  onDelete: (id: string) => void;
  currency: string;
  categories: { id: string; name: string, color?: string }[];
  onEdit?: (transaction: TransactionData) => void;
  isSelected?: boolean;
  onSelectToggle?: () => void;
};

export default function Transaction({ transaction, onDelete, currency, categories, onEdit, isSelected, onSelectToggle }: TransactionProps) {
  const { isOpen, onOpen, onClose } = useDisclosure();
  const { isOpen: isSplitsOpen, onToggle: onSplitsToggle } = useDisclosure();
  const { mutate } = useSWRConfig();
  const { bulkUpdateTransaction } = useBulkUpdateTransaction();
  const toast = useToast();
  const categoriesWithNone = [...(categories || []), { id: ',', name: 'None', color: 'gray.300' }];

  const handleUpdate = async (data: TransactionData | CategoryData) => {
    if (onEdit) {
      onEdit(data as TransactionData);
      return;
    }
    if ('amount' in data) {
      try {
        const selectedCategory = categories.find(cat => cat.id === data.category_id);
        const transactionData: TransactionType = {
          ...data,
          id: data.id!,
          created_at: transaction.created_at,
          category: selectedCategory?.name || undefined,
          category_id: data.category_id || undefined,
        };
        const splitsData: SplitRequest[] = data.splits?.map((split: { payer_name: string; amount: number; category_id?: string }) => ({
          payer_name: split.payer_name,
          amount: split.amount,
          category_id: split.category_id
        })) || [];
        await bulkUpdateTransaction([{ ...transactionData, splits: splitsData }]);
        mutate((key) => typeof key === 'string' && key.startsWith('/categories'));
      } catch (error) {
        console.error('Error updating transaction:', error);
        throw error;
      }
    }
  };

  const hoverBg = useColorModeValue('gray.50', 'gray.750');
  const mutedColor = useColorModeValue('gray.500', 'gray.400');

  const formatAmount = (amount: number) => {
    return `${currency}${Math.abs(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const userPart = transaction.splits 
    ? transaction.amount - transaction.splits.reduce((sum, split) => sum + split.amount, 0)
    : transaction.amount;

  const matchedCategory = transaction.category_id
    ? categories.find(cat => cat.id === transaction.category_id)
    : categories.find(cat => cat.name.trim().toLowerCase() === (transaction.category || '').trim().toLowerCase());

  // Format date compactly
  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    const now = new Date();
    const isThisYear = date.getFullYear() === now.getFullYear();
    
    if (isThisYear) {
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' });
  };

  return (
    <>
      <Box 
        px={3}
        py={2.5}
        w="100%"
        _hover={{ bg: hoverBg }}
        transition="background 0.15s ease"
        cursor="default"
      >
        <VStack align="stretch" spacing={0} w="100%">
          {/* Row 1: Checkbox + Dot + Name + Category + Amount + Menu */}
          <HStack spacing={2} w="100%" align="center">
            {/* Checkbox */}
            <Checkbox
              isChecked={isSelected}
              onChange={onSelectToggle}
              size="sm"
              colorScheme="purple"
              flexShrink={0}
            />
            
            {/* Account indicator dot */}
            {transaction.account ? (
              <Tooltip label={transaction.account} hasArrow>
                <Box 
                  w="10px" 
                  h="10px" 
                  borderRadius="full" 
                  bg={transaction.account_color || 'gray.400'} 
                  flexShrink={0}
                />
              </Tooltip>
            ) : (
              <Box w="10px" flexShrink={0} />
            )}
            
            {/* Name */}
            <Text 
              fontWeight="medium" 
              fontSize="sm"
              noOfLines={1}
              flex={1}
              minW={0}
            >
              {transaction.source}
            </Text>
            
            {/* Category badge */}
            {matchedCategory ? (
              <Tooltip label={matchedCategory.name} hasArrow placement="top" openDelay={300}>
                <Badge
                  bg={matchedCategory.color || '#EEE'}
                  color={(() => {
                    const bg = matchedCategory.color || '#EEE';
                    if (!bg.startsWith('#') || bg.length < 7) return '#222';
                    const r = parseInt(bg.substr(1,2),16);
                    const g = parseInt(bg.substr(3,2),16);
                    const b = parseInt(bg.substr(5,2),16);
                    return (r*0.299 + g*0.587 + b*0.114) > 186 ? '#222' : '#FFF';
                  })()}
                  fontSize="2xs"
                  px={1.5}
                  py={0}
                  borderRadius="sm"
                  fontWeight="semibold"
                  flexShrink={0}
                  maxW="90px"
                  noOfLines={1}
                  cursor="default"
                >
                  {matchedCategory.name}
                </Badge>
              </Tooltip>
            ) : transaction.category ? (
              <Tooltip label={transaction.category} hasArrow placement="top" openDelay={300}>
                <Badge 
                  bg="gray.600" 
                  color="white"
                  fontSize="2xs"
                  px={1.5}
                  py={0}
                  borderRadius="sm"
                  fontWeight="medium"
                  flexShrink={0}
                  maxW="90px"
                  noOfLines={1}
                  cursor="default"
                >
                  {transaction.category}
                </Badge>
              </Tooltip>
            ) : null}
            
            {/* Amount */}
            <MoneyText 
              amount={userPart} 
              symbol={currency} 
              fontSize="sm" 
              mobileFontSize="sm"
            />
            
            {/* Menu */}
            <Menu>
              <MenuButton
                as={IconButton}
                icon={<FontAwesomeIcon icon={faEllipsisV} size="xs" />}
                variant="ghost"
                size="xs"
                aria-label="Options"
                minW="24px"
                h="24px"
                flexShrink={0}
              />
              <MenuList>
                <MenuItem onClick={onOpen}>Edit</MenuItem>
                {matchedCategory && (
                  <MenuItem
                    onClick={async () => {
                      const escaped = transaction.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                      try {
                        await createCategoryRegexRule({
                          category_id: matchedCategory.id,
                          pattern: `(?i)${escaped}`,
                          match_field: 'source',
                          enabled: true,
                        });
                        toast({ title: `Rule created for "${matchedCategory.name}"`, status: 'success', duration: 3000 });
                      } catch {
                        toast({ title: 'Failed to create rule', status: 'error', duration: 3000 });
                      }
                    }}
                  >
                    Create rule from this
                  </MenuItem>
                )}
                <MenuDivider />
                <MenuItem onClick={() => onDelete(transaction.id)} color="red.500">Delete</MenuItem>
              </MenuList>
            </Menu>
          </HStack>
          
          {/* Row 2: Details + Date (indented to align with name) */}
          <HStack spacing={2} justify="space-between" pl="42px">
            <Text 
              fontSize="xs" 
              color={mutedColor}
              noOfLines={1}
              flex={1}
              minW={0}
            >
              {transaction.details || '\u00A0'}
            </Text>
            <Text 
              fontSize="xs" 
              color={mutedColor}
              flexShrink={0}
              pr="32px"
            >
              {formatDate(transaction.created_at)}
            </Text>
          </HStack>
        </VStack>
        
        {/* Splits (collapsible) */}
        {transaction.splits && transaction.splits.length > 0 && (
          <Box pl="42px" mt={1}>
            <Button
              size="xs"
              variant="ghost"
              onClick={onSplitsToggle}
              rightIcon={<FontAwesomeIcon icon={isSplitsOpen ? faChevronUp : faChevronDown} size="xs" />}
              color={mutedColor}
              _hover={{ bg: 'transparent' }}
              justifyContent="flex-start"
              px={0}
              h="20px"
            >
              <Text fontSize="xs">
                {transaction.splits.length} split{transaction.splits.length !== 1 ? 's' : ''}
              </Text>
            </Button>
            <Collapse in={isSplitsOpen} animateOpacity>
              <VStack align="stretch" spacing={0} mt={1}>
                {transaction.splits.map((split) => {
                  const splitCategory = categories.find(c => c.id === split.category_id);
                  return (
                    <HStack key={split.id} justify="space-between" py={0.5}>
                      <HStack spacing={2}>
                        <Text fontSize="xs" color={mutedColor}>
                          {split.payer_name}
                        </Text>
                        {splitCategory && (
                          <Badge
                            bg={splitCategory.color || '#EEE'}
                            color={(() => {
                              const bg = splitCategory.color || '#EEE';
                              if (!bg.startsWith('#') || bg.length < 7) return '#222';
                              const r = parseInt(bg.substr(1,2),16);
                              const g = parseInt(bg.substr(3,2),16);
                              const b = parseInt(bg.substr(5,2),16);
                              return (r*0.299 + g*0.587 + b*0.114) > 186 ? '#222' : '#FFF';
                            })()}
                            fontSize="2xs"
                            px={1.5}
                            py={0}
                            borderRadius="sm"
                            fontWeight="semibold"
                          >
                            {splitCategory.name}
                          </Badge>
                        )}
                      </HStack>
                      <Text fontSize="xs" color={mutedColor}>
                        {formatAmount(split.amount)}
                      </Text>
                    </HStack>
                  );
                })}
              </VStack>
            </Collapse>
          </Box>
        )}
      </Box>
      
      <EntityForm
        type="transaction"
        isOpen={isOpen}
        onClose={onClose}
        onSubmit={handleUpdate}
        initialData={transaction}
        categories={categoriesWithNone}
        title="Edit Transaction"
      />
    </>
  );
}
