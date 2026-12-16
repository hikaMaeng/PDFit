import { useSyncExternalStore, type ReactNode } from 'react';
import type { ViewerPanel } from '../../model/viewerPanel.js';

export function ViewerPanelSlot({ panel, children }: { panel: ViewerPanel; children: (open: boolean) => ReactNode }) {
  const open = useSyncExternalStore(panel.subscribe, panel.isOpen, panel.isOpen);
  return <>{children(open)}</>;
}
