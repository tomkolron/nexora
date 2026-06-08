'use client';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { useState, useEffect } from 'react';
import { faXmark, faPlus, faTrash } from '@fortawesome/free-solid-svg-icons'
import {
  Box,
  Button,
  FormControl,
  FormLabel,
  HStack,
  Text,
  Input,
  Select,
  VStack,
  useBreakpointValue,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalFooter,
  ModalBody,
  ModalCloseButton,
  Checkbox,
  useColorModeValue,
  IconButton,
  SimpleGrid,
} from '@chakra-ui/react';
import ColorPicker from './ColorPicker';
import AddButton from '../AddButton';
import AmountInput from '../AmountInput';
import { useModal } from '@/contexts/ModalContext';
import { Account, useAccounts } from '@/lib/api';

export type EntityType = 'transaction' | 'category';

export type CategoryOption = {
  id: string;
  name: string;
}

export type TransactionSplit = {
  payer_name: string;
  amount: number;
  category_id?: string;
}

export type TransactionData = {
  id?: string;
  amount: number;
  source: string;
  details?: string;
  category_id?: string | null;
  category?: string;
  timestamp?: string;
  account_id?: string | null;
  account?: string | null;
  splits?: TransactionSplit[];
}

export type CategoryData = {
  id?: string;
  name: string;
  monthly_budget?: number | null;
  budget_amount?: number | null;
  budget_period?: 'week' | 'month' | 'year';
  color?: string;
}

export type EntityFormProps = {
  type: EntityType;
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (data: TransactionData | CategoryData) => Promise<void>;
  initialData?: TransactionData | CategoryData;
  categories?: CategoryOption[];
  title?: string;
}

export default function EntityForm({ 
  type, 
  isOpen, 
  onClose, 
  onSubmit, 
  initialData, 
  categories,
  title 
}: EntityFormProps) {
  // Common fields
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [details, setDetails] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [monthlyBudget, setMonthlyBudget] = useState('');
  const [budgetPeriod, setBudgetPeriod] = useState<'week' | 'month' | 'year'>('month');
  const [selectedColor, setSelectedColor] = useState('');
  
  // Transaction specific fields
  const [customDate, setCustomDate] = useState('');
  const [customTime, setCustomTime] = useState('');
  const [useCustomDateTime, setUseCustomDateTime] = useState(false);
  const [splits, setSplits] = useState<{ payer_name: string; amount: string; category_id?: string }[]>([]);
  const isMobile = useBreakpointValue({ base: true, md: false }, { ssr: false });
  const { openModal, closeModal } = useModal();

  // Color mode values - moved outside conditional blocks
  const bgColor = useColorModeValue('white', 'gray.800');
  const borderColor = useColorModeValue('gray.200', 'gray.700');
  const textColor = useColorModeValue('black', 'white');
  const iconColor = useColorModeValue('black', 'white');

  // Track modal state for bottom bar hiding
  useEffect(() => {
    if (!openModal || !closeModal || typeof isMobile === 'undefined') {
      return;
    }
    
    if (isOpen && isMobile) {
      openModal();
    } else if (!isOpen && isMobile) {
      closeModal();
    }
  }, [isOpen, isMobile, openModal, closeModal]);
  const { accounts } = useAccounts();

  // Reset form when modal opens/closes or initialData changes
  useEffect(() => {
    if (isOpen) {
      if (initialData) {
        if (type === 'transaction') {
          const transactionData = initialData as TransactionData;
          setAmount(transactionData.amount?.toString() || '');
          setName(transactionData.source || '');
          setDetails(transactionData.details || '');
          setAccountId(accounts?.find(acc => acc.name === transactionData.account)?.id || '');
          // Try to find the category ID by name if category_id is not available
          if (transactionData.category_id) {
            setCategoryId(transactionData.category_id.toString());
          } else if (transactionData.category && categories) {
            const category = categories.find(cat => cat.name === transactionData.category);
            if (category) {
              setCategoryId(category.id.toString());
            }
          }
          if (transactionData.timestamp) {
            const date = new Date(transactionData.timestamp);
            setCustomDate(date.toISOString().split('T')[0]);
            setCustomTime(date.toTimeString().slice(0, 5));
            setUseCustomDateTime(true);
          }
          if (transactionData.splits) {
            setSplits(transactionData.splits.map(split => ({
              payer_name: split.payer_name,
              amount: split.amount.toString(),
              category_id: split.category_id
            })));
          }
        } else {
          const categoryData = initialData as CategoryData;
          setName(categoryData.name || '');
          // Use budget_amount if available, fallback to monthly_budget
          const amount = categoryData.budget_amount || categoryData.monthly_budget;
          setMonthlyBudget(amount?.toString() || '');
          setBudgetPeriod(categoryData.budget_period || 'month');
          setSelectedColor(categoryData.color || '');
        }
      } else {
        resetForm();
      }
    }
  }, [isOpen, initialData, type, categories]);

  const resetForm = () => {
    setName('');
    setAmount('');
    setDetails('');
    setCategoryId('');
    setMonthlyBudget('');
    setBudgetPeriod('month');
    setCustomDate('');
    setCustomTime('');
    setUseCustomDateTime(false);
    setSplits([]);
    setSelectedColor('#FF6B6B');
  };

  const handleSubmit = async () => {
    if (type === 'transaction') {
      if (!amount || !name) return;
      
      const data: TransactionData = {
        amount: parseFloat(amount),
        source: name.trim(),
        details: details.trim() || undefined,
      };

      // Add splits if any
      if (splits.length > 0) {
        data.splits = splits.map(split => ({
          payer_name: split.payer_name.trim(),
          amount: parseFloat(split.amount),
          category_id: split.category_id || undefined
        }));
      }

      // For new transactions, send category name
      if (!initialData && categoryId) {
        const selectedCategory = categories?.find(cat => cat.id === categoryId);
        if (selectedCategory) {
          data.category = selectedCategory.name;
        }
      }
      // For updates, send category_id
      else if (initialData) {
        data.id = (initialData as TransactionData).id;
        data.category_id = categoryId || null;
      }

      if (useCustomDateTime && customDate && customTime) {
        const [hours, minutes] = customTime.split(':');
        const date = new Date(customDate);
        const localDate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), parseInt(hours), parseInt(minutes));
        const year = localDate.getFullYear();
        const month = String(localDate.getMonth() + 1).padStart(2, '0');
        const day = String(localDate.getDate()).padStart(2, '0');
        const hour = String(localDate.getHours()).padStart(2, '0');
        const minute = String(localDate.getMinutes()).padStart(2, '0');
        data.timestamp = `${year}-${month}-${day} ${hour}:${minute}:00`;
      }

      if (accountId) {
        data.account_id = accountId;
      }

      await onSubmit(data);
    } else {
      if (!name) return;
      
      const budgetAmount = monthlyBudget ? parseFloat(monthlyBudget) : null;
      
      const data: CategoryData = {
        name: name.trim(),
        budget_amount: budgetAmount,
        monthly_budget: budgetAmount, // Backward compatibility
        budget_period: budgetPeriod,
        color: selectedColor,
      };

      if (initialData) {
        data.id = (initialData as CategoryData).id;
      }

      await onSubmit(data);
    }

    resetForm();
    onClose();
  };

  const addSplit = () => {
    setSplits([...splits, { payer_name: '', amount: '', category_id: '' }]);
  };

  const removeSplit = (index: number) => {
    setSplits(splits.filter((_, i) => i !== index));
  };

  const updateSplit = (index: number, field: 'payer_name' | 'amount' | 'category_id', value: string) => {
    const newSplits = [...splits];
    newSplits[index] = { ...newSplits[index], [field]: value };
    setSplits(newSplits);
  };

  const renderFormFields = () => {
    if (type === 'transaction') {
      return (
        <>
          <FormControl isRequired >
            <FormLabel>Amount</FormLabel>
            <AmountInput
              value={parseFloat(amount) || 0}
              onChange={(value) => setAmount(value.toString())}
              placeholder="0.00"
              size="md"
              isRequired={true}
            />
          </FormControl>
          <FormControl isRequired>
            <FormLabel>Payee / merchant</FormLabel>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Supermarket, Netflix, Rent"
            />
          </FormControl>
          <FormControl>
            <FormLabel>Notes</FormLabel>
            <Input
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="Any extra notes (optional)"
            />
          </FormControl>
          <FormControl>
            <FormLabel>Category</FormLabel>
            <Select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              placeholder="Select category (optional)"
            >
              {categories?.map((cat) => (
                <option key={cat.id} value={cat.id.toString()}>
                  {cat.name}
                </option>
              ))}
            </Select>
          </FormControl>
          <FormControl>
            <FormLabel>Account</FormLabel>
            <Select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              placeholder="Select account (optional)"
            >
              {accounts?.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </Select>
          </FormControl>

          <FormControl >
            <FormLabel fontSize="sm" fontWeight="medium" mb={1}>
              Split with others
            </FormLabel>
            {splits.length > 0 && (
              <VStack align="stretch" spacing={2} mt={2}>
                {splits.map((split, index) => (
                  <SimpleGrid key={index} columns={[1, 2, 2]} spacing={2}>
                    <FormControl>
                      <Input
                        value={split.payer_name}
                        onChange={(e) => updateSplit(index, 'payer_name', e.target.value)}
                        placeholder="Name"
                        size="sm"
                      />
                    </FormControl>
                    <FormControl>
                        <Select
                            value={split.category_id || ''}
                            onChange={(e) => updateSplit(index, 'category_id', e.target.value)}
                            placeholder="Category"
                            size="sm"
                        >
                            {categories?.map((cat) => (
                                <option key={cat.id} value={cat.id.toString()}>
                                    {cat.name}
                                </option>
                            ))}
                        </Select>
                    </FormControl>
                    <HStack>
                      <FormControl>
                        <Input
                          type="number"
                          step="0.01"
                          value={split.amount}
                          onChange={(e) => updateSplit(index, 'amount', e.target.value)}
                          placeholder="Amount"
                          size="sm"
                        />
                      </FormControl>
                      <IconButton
                        aria-label="Remove split"
                        icon={<FontAwesomeIcon icon={faTrash} />}
                        size="sm"
                        colorScheme="red"
                        variant="ghost"
                        onClick={() => removeSplit(index)}
                      />
                    </HStack>
                  </SimpleGrid>
                ))}
              </VStack>
            )}
            <Button
              size="sm"
              leftIcon={<FontAwesomeIcon icon={faPlus} />}
              onClick={addSplit}
              variant="ghost"
              mt={2}
              ml={0}
            >
              Add payer
            </Button>
          </FormControl>

          <FormControl >
            <Checkbox
              isChecked={useCustomDateTime}
              onChange={(e) => {
                setUseCustomDateTime(e.target.checked);
                if (e.target.checked) {
                  const now = new Date();
                  setCustomDate(now.toISOString().split('T')[0]);
                  setCustomTime(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
                }
              }}
            >
              Use custom date/time
            </Checkbox>
          </FormControl>
          {useCustomDateTime && (
            <>
              <FormControl >
                <FormLabel>Date</FormLabel>
                <Input
                  type="date"
                  value={customDate}
                  onChange={(e) => setCustomDate(e.target.value)}
                />
              </FormControl>
              <FormControl >
                <FormLabel>Time</FormLabel>
                <Input
                  type="time"
                  value={customTime}
                  onChange={(e) => setCustomTime(e.target.value)}
                />
              </FormControl>
            </>
          )}
        </>
      );
    } else {
      return (
        <>
          <FormControl isRequired>
            <FormLabel>Name</FormLabel>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter category name"
            />
          </FormControl>
          <FormControl>
            <FormLabel>Spending goal</FormLabel>
            <HStack>
                <AmountInput
                value={parseFloat(monthlyBudget) || 0}
                onChange={(value) => setMonthlyBudget(value.toString())}
                placeholder="0.00"
                size="md"
                isRequired={false}
                />
                <Select
                    w="150px"
                    value={budgetPeriod}
                    onChange={(e) => setBudgetPeriod(e.target.value as 'week' | 'month' | 'year')}
                >
                    <option value="week">Per week</option>
                    <option value="month">Per month</option>
                    <option value="year">Per year</option>
                </Select>
            </HStack>
          </FormControl>
          <FormControl>
            <FormLabel>Color</FormLabel>
            <Box>
              <ColorPicker
                selectedColor={selectedColor}
                onChange={setSelectedColor}
              />
            </Box>
          </FormControl>
        </>
      );
    }
  };

  // For mobile, use the slide-up panel
  if (isMobile) {
    return (
      <Box 
        zIndex={1000}
        as="form" 
        onSubmit={handleSubmit}
        w="100%"
        maxW="100%"
        bottom={isOpen ? '0px' : '-100%'}
        left="0"
        right="0"
        transition="all 0.3s ease-in-out"
        bg={bgColor}
        position="fixed"
        p={6}
        borderTopRadius="2xl"
        boxShadow="0 -4px 6px -1px rgba(0, 0, 0, 0.1), 0 -2px 4px -1px rgba(0, 0, 0, 0.06)"
        borderWidth="1px"
        borderColor={borderColor}
      >
        <VStack spacing={4} align="stretch">
          <Box alignSelf="end" mb={2}>
            <FontAwesomeIcon 
              onClick={onClose} 
              icon={faXmark} 
              style={{ fontSize: '1.2rem', cursor: 'pointer', color: iconColor }}
            />
          </Box>
          <Text fontSize="xl" fontWeight="bold" mb={2} color={textColor}>
            {title || (initialData ? `Edit ${type}` : `Add ${type}`)}
          </Text>
          {renderFormFields()}
          <Button 
            type="submit" 
            colorScheme="green" 
            width="100%"
          >
            {initialData ? 'Save' : 'Done'}
          </Button>
        </VStack>
      </Box>
    );
  }

  // For desktop, use a modal
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>{title || (initialData ? `Edit ${type}` : `Add ${type}`)}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Box as="form" onSubmit={handleSubmit}>
            <VStack spacing={4}>
              {renderFormFields()}
            </VStack>
          </Box>
        </ModalBody>
        <ModalFooter>
          <Button variant="outline" mr={3} onClick={onClose} width="100%" colorScheme="gray">
            Cancel
          </Button>
          <AddButton onAdd={handleSubmit} label={initialData ? 'Save' : 'Add'} >
          </AddButton>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}