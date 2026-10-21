'use client';
// Chakra's ModalContent, plus swipe-down-to-close where the theme shows it as
// a bottom sheet (phones; centred from `md` up). Drop-in for <ModalContent>.
import { forwardRef } from 'react';
import { ModalContent, ModalContentProps, useBreakpointValue, useMergeRefs, useModalContext } from '@chakra-ui/react';
import { useSwipeToClose } from '../lib/swipeToClose';

const SheetModalContent = forwardRef<HTMLElement, ModalContentProps>(function SheetModalContent(props, ref) {
  const { onClose } = useModalContext();
  const sheet = useBreakpointValue({ base: true, md: false }, { ssr: false }) ?? false;
  const swipeRef = useSwipeToClose<HTMLElement>(onClose, sheet);
  return <ModalContent {...props} ref={useMergeRefs(ref, swipeRef)} />;
});

export default SheetModalContent;
