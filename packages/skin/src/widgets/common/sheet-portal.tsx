import type { ReactNode, RefObject } from 'react';
import type { Focusable } from '../../escape';

export interface SheetPortalProps {
  open: boolean;
  mounted: boolean;
  label?: string;
  enter: boolean;
  initialFocus?: RefObject<Focusable | null>;
  returnFocus?: string;
  onRequestClose(): void;
  restore: RefObject<(() => boolean) | undefined>;
  children: ReactNode;
}

/** A separate-window host presents the sheet through the native Modal. */
export function SheetPortal(_props: SheetPortalProps) {
  return null;
}
