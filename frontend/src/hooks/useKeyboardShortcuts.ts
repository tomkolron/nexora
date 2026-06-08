'use client';

import { useEffect, useCallback } from 'react';
import { TimePeriod } from '@/types';

type KeyboardShortcutsConfig = {
  onNewCategory?: () => void;
  onUpload?: () => void;
  onSearch?: () => void;
  onPeriodChange?: (period: TimePeriod) => void;
  enabled?: boolean;
};

export function useKeyboardShortcuts({
  onNewCategory,
  onUpload,
  onSearch,
  onPeriodChange,
  enabled = true,
}: KeyboardShortcutsConfig) {
  const handleKeyDown = useCallback((event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable ||
      !enabled
    ) {
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    switch (event.key.toLowerCase()) {
      case 'c':
        event.preventDefault();
        onNewCategory?.();
        break;
      case 'u':
        event.preventDefault();
        onUpload?.();
        break;
      case '/':
        event.preventDefault();
        onSearch?.();
        break;
      case 't':
        event.preventDefault();
        onPeriodChange?.('today');
        break;
      case 'w':
        event.preventDefault();
        onPeriodChange?.('week');
        break;
      case 'm':
        event.preventDefault();
        onPeriodChange?.('month');
        break;
      case 'y':
        event.preventDefault();
        onPeriodChange?.('year');
        break;
    }
  }, [onNewCategory, onUpload, onSearch, onPeriodChange, enabled]);

  useEffect(() => {
    if (enabled) {
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
  }, [handleKeyDown, enabled]);
}

// Keyboard shortcuts reference for UI display
export const KEYBOARD_SHORTCUTS = [
  { key: 'C', description: 'New category' },
  { key: 'U', description: 'Upload statement' },
  { key: '/', description: 'Focus search' },
  { key: 'T', description: 'Today view' },
  { key: 'W', description: 'Week view' },
  { key: 'M', description: 'Month view' },
  { key: 'Y', description: 'Year view' },
] as const;




