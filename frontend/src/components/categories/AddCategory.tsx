'use client';

import { useCreateCategory } from '@/lib/api';
import EntityForm from '../common/EntityForm';
import { CategoryData } from '@/types';
import { Box } from '@chakra-ui/react';

type AddCategoryProps = {
  refreshAll: () => void;
  close: () => void;
  isOpen: boolean;
}

export default function AddCategory({refreshAll, close, isOpen} : AddCategoryProps) {
  const { createCategory } = useCreateCategory();

  const handleSubmit = async (data: CategoryData) => {
    try {
      const budgetAmount = data.budget_amount !== undefined ? data.budget_amount : (data.monthly_budget || null);
      await createCategory(data.name || '', budgetAmount, data.color, data.budget_period);
      refreshAll();
    } catch (error) {
      console.error('Error creating category:', error);
      throw error;
    }
  };

  return (
    <Box zIndex={1000}>
    <EntityForm
      type="category"
      isOpen={isOpen}
      onClose={close}
      onSubmit={handleSubmit}
      title="Add Category"
    />
    </Box>
  );
} 