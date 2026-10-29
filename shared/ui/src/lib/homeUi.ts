'use client';
// Home-page UI state that crosses rooms: only one popover (a tile's timer menu
// or a room's ⋯ menu) is open at a time, and only one sensor is expanded.
// Opening a sensor closes any popover.

import { useSyncExternalStore } from 'react';

type State = { popover: string | null; sensor: string | null };

let state: State = { popover: null, sensor: null };
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach(l => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

const getPopover = () => state.popover;
const getSensor = () => state.sensor;
const serverNull = () => null;

/** `[open, setOpen]` for the popover with this id; opening it closes the others. */
export function usePopover(id: string): [boolean, (open: boolean) => void] {
  const current = useSyncExternalStore(subscribe, getPopover, serverNull);
  return [current === id, (open: boolean) => {
    if (open) set({ popover: id });
    else if (state.popover === id) set({ popover: null });
  }];
}

/** `[expanded, setExpanded]` for the sensor tile with this id. */
export function useExpandedSensor(id: string): [boolean, (expanded: boolean) => void] {
  const current = useSyncExternalStore(subscribe, getSensor, serverNull);
  return [current === id, (expanded: boolean) => {
    if (expanded) set({ sensor: id, popover: null });
    else if (state.sensor === id) set({ sensor: null });
  }];
}
