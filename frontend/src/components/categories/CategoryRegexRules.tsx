'use client';

import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  Badge,
  Box,
  Button,
  FormControl,
  FormLabel,
  HStack,
  IconButton,
  Input,
  Select,
  Switch,
  Text,
  useColorModeValue,
  useDisclosure,
  useToast,
  VStack,
} from '@chakra-ui/react';
import { CloseIcon } from '@chakra-ui/icons';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  applyCategoryRegexRules,
  createCategoryRegexRule,
  deleteCategoryRegexRules,
  updateCategoryRegexRule,
  useCategories,
  useCategoryRegexRules,
  useTransactions,
} from '@/lib/api';
import { CategoryRegexRule as RuleType, Transaction } from '@/types';

function tryRegex(pattern: string): RegExp | null {
  try {
    const jsPattern = pattern.replace(/\(\?i\)/g, '');
    const flags = pattern.includes('(?i)') ? 'i' : '';
    return new RegExp(jsPattern, flags);
  } catch {
    return null;
  }
}

function getMatchText(tx: Transaction, field: string): string {
  if (field === 'details') return tx.details ?? '';
  if (field === 'combined') return [tx.source, tx.details].filter(Boolean).join(' ');
  return tx.source;
}

function matchingTransactions(
  transactions: Transaction[],
  pattern: string,
  matchField: string,
): Transaction[] {
  const re = tryRegex(pattern);
  if (!re) return [];
  return transactions.filter((tx) => re.test(getMatchText(tx, matchField)));
}

const MATCH_FIELD_LABELS: Record<string, string> = {
  source: 'payee / merchant name',
  details: 'memo / notes',
  combined: 'name + notes',
};

function RuleCard({
  rule,
  categories,
  transactions,
}: {
  rule: RuleType;
  categories: { id: string; name: string }[];
  transactions: Transaction[];
}) {
  const toast = useToast();
  const borderColor = useColorModeValue('gray.200', 'gray.600');
  const cardBg = useColorModeValue('white', 'gray.750');
  const muted = useColorModeValue('gray.500', 'gray.400');
  const matchBg = useColorModeValue('gray.50', 'gray.700');

  const [editing, setEditing] = useState(false);
  const [editPattern, setEditPattern] = useState(rule.pattern);
  const [editCategoryId, setEditCategoryId] = useState(rule.category_id);
  const [editMatchField, setEditMatchField] = useState(rule.match_field);

  const categoryName = useMemo(
    () => categories.find((c) => c.id === rule.category_id)?.name ?? 'Unknown',
    [categories, rule.category_id],
  );

  const matches = useMemo(
    () => matchingTransactions(transactions, rule.pattern, rule.match_field),
    [transactions, rule.pattern, rule.match_field],
  );

  const onUpdate = async (patch: Record<string, unknown>) => {
    try {
      await updateCategoryRegexRule({ id: rule.id, ...patch });
    } catch {
      toast({ title: 'Update failed', status: 'error', duration: 3000 });
    }
  };

  const onSaveEdit = async () => {
    const patch: Record<string, string> = {};
    if (editPattern !== rule.pattern) patch.pattern = editPattern;
    if (editCategoryId !== rule.category_id) patch.category_id = editCategoryId;
    if (editMatchField !== rule.match_field) patch.match_field = editMatchField;
    if (Object.keys(patch).length > 0) {
      await onUpdate(patch);
    }
    setEditing(false);
  };

  return (
    <Box
      borderWidth="1px"
      borderColor={borderColor}
      borderRadius="xl"
      bg={cardBg}
      p={{ base: 3, md: 4 }}
      opacity={rule.enabled ? 1 : 0.55}
      transition="opacity 0.2s ease"
    >
      <HStack justify="space-between" align="center" mb={editing ? 3 : 1}>
        <HStack spacing={2} align="center">
          <Text fontWeight="semibold" fontSize="sm">{categoryName}</Text>
          {rule.source === 'ai' && (
            <Badge colorScheme="purple" variant="subtle" fontSize="2xs">AI</Badge>
          )}
          <Badge colorScheme="gray" variant="subtle" fontSize="2xs">
            {matches.length} match{matches.length !== 1 ? 'es' : ''}
          </Badge>
        </HStack>
        <HStack spacing={2}>
          <Switch
            size="sm"
            colorScheme="purple"
            isChecked={rule.enabled}
            onChange={(e) => onUpdate({ enabled: e.target.checked })}
          />
          <IconButton
            aria-label="Delete rule"
            icon={<CloseIcon boxSize={2} />}
            size="xs"
            variant="ghost"
            colorScheme="red"
            onClick={async () => {
              try {
                await deleteCategoryRegexRules([rule.id]);
              } catch {
                toast({ title: 'Delete failed', status: 'error', duration: 3000 });
              }
            }}
          />
        </HStack>
      </HStack>

      {editing ? (
        <VStack align="stretch" spacing={3}>
          <HStack spacing={3} flexWrap="wrap">
            <FormControl flex="1" minW="160px">
              <FormLabel fontSize="xs" mb={1}>Category</FormLabel>
              <Select size="sm" value={editCategoryId} onChange={(e) => setEditCategoryId(e.target.value)}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            </FormControl>
            <FormControl flex="1" minW="120px" maxW="180px">
              <FormLabel fontSize="xs" mb={1}>Look in</FormLabel>
              <Select size="sm" value={editMatchField} onChange={(e) => setEditMatchField(e.target.value)}>
                <option value="source">Payee / merchant name</option>
                <option value="details">Memo / notes</option>
                <option value="combined">Both name and notes</option>
              </Select>
            </FormControl>
          </HStack>
          <FormControl>
            <FormLabel fontSize="xs" mb={1}>Pattern</FormLabel>
            <Input
              size="sm"
              fontFamily="mono"
              fontSize="sm"
              value={editPattern}
              onChange={(e) => setEditPattern(e.target.value)}
            />
          </FormControl>
          <HStack spacing={2}>
            <Button size="sm" colorScheme="purple" onClick={onSaveEdit}>Save</Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditing(false);
                setEditPattern(rule.pattern);
                setEditCategoryId(rule.category_id);
                setEditMatchField(rule.match_field);
              }}
            >
              Cancel
            </Button>
          </HStack>
        </VStack>
      ) : (
        <Box>
          <HStack spacing={1} align="baseline">
            <Text
              fontSize="sm"
              fontFamily="mono"
              cursor="pointer"
              onClick={() => setEditing(true)}
              _hover={{ color: 'purple.400' }}
              transition="color 0.15s ease"
            >
              {rule.pattern}
            </Text>
          </HStack>
          <Text fontSize="xs" color={muted} mt={0.5}>
            {MATCH_FIELD_LABELS[rule.match_field] ?? rule.match_field}
            {rule.priority > 0 && ` · priority ${rule.priority}`}
            {' · '}
            <Text
              as="span"
              cursor="pointer"
              color="purple.400"
              _hover={{ textDecoration: 'underline' }}
              onClick={() => setEditing(true)}
            >
              edit
            </Text>
          </Text>
        </Box>
      )}

      {!editing && matches.length > 0 && (
        <Box mt={2} p={2} bg={matchBg} borderRadius="md" maxH="100px" overflowY="auto">
          <Text fontSize="xs" color={muted} mb={1}>
            {matches.length} matched transaction{matches.length !== 1 ? 's' : ''}:
          </Text>
          {matches.slice(0, 4).map((tx) => (
            <Text key={tx.id} fontSize="xs" noOfLines={1}>
              {tx.source}
              {tx.details && <Text as="span" color={muted}> — {tx.details}</Text>}
            </Text>
          ))}
          {matches.length > 4 && (
            <Text fontSize="xs" color={muted}>…and {matches.length - 4} more</Text>
          )}
        </Box>
      )}
    </Box>
  );
}

export default function CategoryRegexRules() {
  const toast = useToast();
  const { rules, isLoading } = useCategoryRegexRules();
  const { categories } = useCategories();
  const { data: txData } = useTransactions('year');
  const muted = useColorModeValue('gray.500', 'gray.400');
  const borderColor = useColorModeValue('gray.200', 'gray.600');

  const transactions = txData?.transactions ?? [];

  const [categoryId, setCategoryId] = useState('');
  const [pattern, setPattern] = useState('');
  const [matchField, setMatchField] = useState('source');
  const [submitting, setSubmitting] = useState(false);
  const [applying, setApplying] = useState(false);
  const { isOpen: isApplyAllOpen, onOpen: onApplyAllOpen, onClose: onApplyAllClose } = useDisclosure();
  const applyAllCancelRef = useRef<HTMLButtonElement>(null);

  const catList = useMemo(
    () => (categories ?? []).map((c) => ({ id: c.id, name: c.name })),
    [categories],
  );

  const aiRules = useMemo(() => rules.filter((r) => r.source === 'ai'), [rules]);

  const livePreview = useMemo(() => {
    if (!pattern.trim()) return [];
    return matchingTransactions(transactions, pattern.trim(), matchField).slice(0, 5);
  }, [transactions, pattern, matchField]);

  const onAdd = useCallback(async () => {
    if (!categoryId || !pattern.trim()) {
      toast({ title: 'Pick a category and enter a pattern', status: 'warning', duration: 3000 });
      return;
    }
    setSubmitting(true);
    try {
      await createCategoryRegexRule({
        category_id: categoryId,
        pattern: pattern.trim(),
        match_field: matchField,
        priority: 0,
        enabled: true,
      });
      setPattern('');
      toast({ title: 'Rule added', status: 'success', duration: 2000 });
    } catch {
      toast({
        title: 'Invalid regex pattern',
        description: 'Check that the pattern is valid regex syntax.',
        status: 'error',
        duration: 5000,
      });
    } finally {
      setSubmitting(false);
    }
  }, [categoryId, pattern, matchField, toast]);

  const onRunBatch = useCallback(async () => {
    setApplying(true);
    try {
      const { updated } = await applyCategoryRegexRules('uncategorized');
      toast({
        title: updated ? `Categorized ${updated} transactions` : 'No new matches',
        status: 'success',
        duration: 3000,
      });
    } catch {
      toast({ title: 'Apply failed', status: 'error', duration: 4000 });
    } finally {
      setApplying(false);
    }
  }, [toast]);

  const onApplyAllConfirm = useCallback(async () => {
    onApplyAllClose();
    setApplying(true);
    try {
      const { updated } = await applyCategoryRegexRules('all');
      toast({
        title: updated ? `Updated ${updated} transactions` : 'No matches to apply',
        status: 'success',
        duration: 4000,
      });
    } catch {
      toast({ title: 'Apply failed', status: 'error', duration: 4000 });
    } finally {
      setApplying(false);
    }
  }, [toast, onApplyAllClose]);

  const onDeleteAllAi = useCallback(async () => {
    if (aiRules.length === 0) return;
    try {
      await deleteCategoryRegexRules(aiRules.map((r) => r.id));
      toast({ title: `Removed ${aiRules.length} AI rules`, status: 'info', duration: 3000 });
    } catch {
      toast({ title: 'Delete failed', status: 'error', duration: 3000 });
    }
  }, [aiRules, toast]);

  if (isLoading && rules.length === 0) {
    return <Text color={muted}>Loading rules…</Text>;
  }

  const formBg = useColorModeValue('white', 'gray.800');
  const actionBg = useColorModeValue('gray.50', 'gray.750');

  return (
    <VStack align="stretch" spacing={5}>
      {/* Plain-English description */}
      <Box p={{ base: 3, md: 4 }} borderWidth="1px" borderColor={borderColor} borderRadius="xl" bg={actionBg}>
        <Text fontSize="sm" color={muted} lineHeight="1.6">
          <strong>How rules work:</strong> each rule watches your transactions and automatically assigns a category when a keyword matches.
          For example, a rule with keyword <Text as="span" fontFamily="mono" fontSize="xs" bg={useColorModeValue('gray.100', 'gray.700')} px={1} borderRadius="sm">(?i)netflix</Text> will
          categorize every Netflix charge under the category you choose — no manual sorting needed.
          AI rules are generated automatically when you sync or upload a statement.
        </Text>
      </Box>

      {/* Add rule form */}
      <Box p={{ base: 4, md: 5 }} borderWidth="1px" borderColor={borderColor} borderRadius="xl" bg={formBg}>
        <Text fontSize="sm" fontWeight="bold" mb={3} color={muted}>
          Create Rule
        </Text>
        <VStack align="stretch" spacing={3}>
          <HStack spacing={3} flexWrap="wrap">
            <FormControl flex="1" minW="160px">
              <FormLabel fontSize="sm" mb={1}>Category</FormLabel>
              <Select
                placeholder="Select category…"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                size="md"
              >
                {catList.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            </FormControl>
            <FormControl flex="1" minW="120px" maxW="180px">
              <FormLabel fontSize="sm" mb={1}>Look in</FormLabel>
              <Select value={matchField} onChange={(e) => setMatchField(e.target.value)} size="md">
                <option value="source">Payee / merchant name</option>
                <option value="details">Memo / notes</option>
                <option value="combined">Both name and notes</option>
              </Select>
            </FormControl>
          </HStack>
          <HStack spacing={2}>
            <Input
              flex="1"
              fontFamily="mono"
              fontSize="sm"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder="(?i)amazon|amzn"
              onKeyDown={(e) => { if (e.key === 'Enter') onAdd(); }}
            />
            <Button colorScheme="purple" onClick={onAdd} isLoading={submitting} flexShrink={0}>
              Add Rule
            </Button>
          </HStack>
          <Text fontSize="xs" color={muted}>
            Tip: start with <Text as="span" fontFamily="mono">(?i)</Text> for case-insensitive matching. Use <Text as="span" fontFamily="mono">|</Text> to match multiple names, e.g. <Text as="span" fontFamily="mono">(?i)amazon|amzn</Text>.
          </Text>

          {pattern.trim() && (
            <Box p={3} bg={actionBg} borderRadius="md">
              {tryRegex(pattern.trim()) === null ? (
                <Text fontSize="sm" color="red.400">Invalid regex pattern</Text>
              ) : livePreview.length > 0 ? (
                <>
                  <Text fontSize="xs" fontWeight="medium" color={muted} mb={1}>
                    Preview — matches {livePreview.length === 5 ? '5+' : livePreview.length} transaction{livePreview.length !== 1 ? 's' : ''}
                  </Text>
                  {livePreview.map((tx) => (
                    <Text key={tx.id} fontSize="sm" noOfLines={1}>
                      {tx.source}
                      {tx.details && <Text as="span" color={muted}> — {tx.details}</Text>}
                    </Text>
                  ))}
                </>
              ) : (
                <Text fontSize="sm" color={muted}>No recent transactions match this pattern</Text>
              )}
            </Box>
          )}
        </VStack>
      </Box>

      {/* Actions */}
      <HStack
        spacing={2}
        p={3}
        bg={actionBg}
        borderRadius="lg"
        flexWrap="wrap"
      >
        <Button size="sm" colorScheme="purple" variant="outline" onClick={onRunBatch} isLoading={applying}>
          Run on uncategorized
        </Button>
        <Button size="sm" colorScheme="orange" variant="outline" onClick={onApplyAllOpen} isLoading={applying}>
          Re-apply all rules
        </Button>
        {aiRules.length > 0 && (
          <Button size="sm" variant="ghost" colorScheme="red" onClick={onDeleteAllAi}>
            Remove all AI rules
          </Button>
        )}
      </HStack>

      <AlertDialog isOpen={isApplyAllOpen} leastDestructiveRef={applyAllCancelRef} onClose={onApplyAllClose}>
        <AlertDialogOverlay />
        <AlertDialogContent>
          <AlertDialogHeader>Re-apply rules to all transactions?</AlertDialogHeader>
          <AlertDialogBody>
            Every transaction where a rule matches will get that rule&apos;s category, even if it was
            already categorized. Transactions you manually categorized are always preserved.
          </AlertDialogBody>
          <AlertDialogFooter>
            <Button ref={applyAllCancelRef} onClick={onApplyAllClose}>Cancel</Button>
            <Button colorScheme="orange" onClick={onApplyAllConfirm} ml={3}>Re-apply</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rule cards */}
      {rules.length === 0 ? (
        <Box p={6} textAlign="center" borderWidth="1px" borderColor={borderColor} borderRadius="xl" borderStyle="dashed">
          <Text color={muted} mb={1}>No rules yet</Text>
          <Text fontSize="sm" color={muted}>
            Add one above, or sync your bank account — AI will automatically generate rules for uncategorized transactions.
          </Text>
        </Box>
      ) : (
        <VStack align="stretch" spacing={3}>
          {rules.map((r) => (
            <RuleCard
              key={r.id}
              rule={r}
              categories={catList}
              transactions={transactions}
            />
          ))}
        </VStack>
      )}
    </VStack>
  );
}
