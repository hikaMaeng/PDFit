import { useCallback, useSyncExternalStore, type DragEventHandler, type ReactNode } from 'react';
import { Box } from '@mui/material';
import type { LibraryControl, LibraryDropTarget } from '../model/libraryControls.js';
import type { TagMenu } from './SidebarDialogs.js';

function useDropTarget(target: LibraryDropTarget, name: string) {
  const subscribe = useCallback((notify: () => void) => target.subscribe(name, notify), [target, name]);
  const over = () => target.isOver(name);
  return useSyncExternalStore(subscribe, over, over);
}

const noMenu = () => () => {};

export function SidebarDropTarget({ target, name, menu, tag, children }: {
  target: LibraryDropTarget;
  name: string;
  menu?: LibraryControl<TagMenu | null>;
  tag?: string;
  children: (dragOver: boolean, menuOpen: boolean) => ReactNode;
}) {
  const over = useDropTarget(target, name);
  const isOpen = () => !!menu && menu.read()?.tag === tag;
  const open = useSyncExternalStore(menu?.subscribe ?? noMenu, isOpen, isOpen);
  return <>{children(over, open)}</>;
}

export function TagFolderDropTarget({ target, name, accent, children, ...events }: {
  target: LibraryDropTarget;
  name: string;
  accent: string;
  children: ReactNode;
  onDragOver: DragEventHandler<HTMLLIElement>;
  onDragLeave: DragEventHandler<HTMLLIElement>;
  onDrop: DragEventHandler<HTMLLIElement>;
}) {
  const over = useDropTarget(target, name);
  return <Box component="li" data-testid="lnb-tag-folder" {...events}
    sx={{ borderRadius: 1, outline: over ? '2px solid' : 'none', outlineColor: accent,
      outlineOffset: -2, backgroundColor: over ? 'action.selected' : undefined }}>
    {children}
  </Box>;
}
