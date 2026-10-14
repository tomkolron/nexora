'use client';
import MobileTabBarBase from '@nexora/ui/components/MobileTabBar';

export default function MobileTabBar() {
  // Automations are native-only for now — see NavBar.
  return <MobileTabBarBase showAutomations />;
}

export * from '@nexora/ui/components/MobileTabBar';
