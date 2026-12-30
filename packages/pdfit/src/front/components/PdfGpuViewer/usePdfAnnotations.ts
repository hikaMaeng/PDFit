import { accountScopedName } from '../../model/browserAccount.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Annotation, AnnotationStyle, AnnotationTool } from '../../../common/protocol/annotations/index.js';
import { createAnnotation, deleteAnnotation, listAnnotations, updateAnnotation } from '../../api/annotations.js';
import { useAnnotationHistory } from '../../annotation/history.js';
import { DEFAULT_ANNOTATION_STYLE } from '../../annotation/model.js';
import { canEditAnnotation, ViewerToolModel } from '../../viewer/toolModel.js';
import { pageRevisionFromUrl } from '../../api/pageRevision.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { publishWindowSyncMessage, subscribeWindowSyncMessage } from '../../model/windowSync.js';
import { sameSnapshot } from '../../model/sameSnapshot.js';

export type AnnotationSaveState = 'loading' | 'saving' | 'saved' | 'error';

const HIGHLIGHT_STYLE: AnnotationStyle = { color: '#facc15', opacity: 0.35, strokeWidth: 1, fillColor: null };
const ANNOTATIONS_CHANGED = 'document-annotations.changed';
type AnnotationChange = { documentId: string; origin: string; scope: string };
type AnnotationWrite = { before?: Annotation; after?: Annotation };
type AnnotationSync = {
  origin: string;
  queue: Promise<void>;
  writes: number;
  generation: number;
  failed: Map<string, AnnotationWrite>;
  current?: Annotation[];
  refresh?: () => void;
  invalidate?: () => Promise<void> | undefined;
};

/** Owns annotation tools, history, persistence, selection, and keyboard shortcuts. */
export function usePdfAnnotations(documentId: string, revision = documentId, enabled = true) {
  const history = useAnnotationHistory();
  const toolModel = useMemo(() => new ViewerToolModel(), [documentId]);
  const tool = useSyncExternalStore(toolModel.subscribe, toolModel.getTool, toolModel.getTool);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [styles, setStyles] = useState<Partial<Record<AnnotationTool, AnnotationStyle>>>({});
  const style = styles[tool] ?? (tool === 'highlight' ? HIGHLIGHT_STYLE : DEFAULT_ANNOTATION_STYLE);
  const [saveState, setSaveState] = useState<AnnotationSaveState>('loading');
  const retryRef = useRef<{ previous: Annotation[]; next: Annotation[] } | null>(null);
  const sync = useMemo<AnnotationSync>(() => ({ origin: createBrowserUuid(), queue: Promise.resolve(),
    writes: 0, generation: 0, failed: new Map() }), [documentId, revision]);

  const persist = useCallback((previous: Annotation[], next: Annotation[]) => {
    const saving = { previous, next };
    retryRef.current = saving;
    sync.writes += 1;
    sync.generation += 1;
    setSaveState('saving');
    sync.queue = sync.queue.then(async () => {
      const fileRevision = pageRevisionFromUrl(revision);
      const previousById = new Map(previous.map((annotation) => [annotation.id, annotation]));
      const nextById = new Map(next.map((annotation) => [annotation.id, annotation]));
      try {
        const changes = new Map(sync.failed);
        for (const id of new Set([...previousById.keys(), ...nextById.keys()])) {
          const before = previousById.get(id);
          const after = nextById.get(id);
          if (!sameSnapshot(before, after)) changes.set(id, { before: changes.has(id) ? changes.get(id)?.before : before, after });
        }
        const entries = [...changes];
        const results = await Promise.allSettled(entries.map(([id, { before, after }]) => {
          if (!after) return deleteAnnotation(id, fileRevision);
          return before ? updateAnnotation(after, fileRevision) : createAnnotation(after, fileRevision);
        }));
        results.forEach((result, index) => {
          const [id, change] = entries[index];
          if (result.status === 'rejected') sync.failed.set(id, change);
          else sync.failed.delete(id);
        });
        if (results.some((result) => result.status === 'fulfilled')) {
          publishWindowSyncMessage<AnnotationChange>(ANNOTATIONS_CHANGED, { documentId, origin: sync.origin, scope: accountScopedName('') });
        }
        if (sync.refresh && retryRef.current === saving) {
          if (results.some((result) => result.status === 'rejected')) setSaveState('error');
          else {
            retryRef.current = null;
            setSaveState('saved');
          }
        }
      } catch {
        if (sync.refresh && retryRef.current === saving) setSaveState('error');
      } finally {
        sync.writes -= 1;
        sync.refresh?.();
      }
    });
  }, [documentId, revision, sync]);

  const commit = useCallback((next: Annotation[], previous?: Annotation[]) => {
    const before = previous ?? history.annotations;
    if (previous) history.commitPreview(previous); else history.commit(next);
    void persist(before, next);
  }, [history.annotations, history.commit, history.commitPreview, persist]);

  // An editor blur and a pointer press on another note can arrive in one React batch.
  useLayoutEffect(() => { sync.current = history.annotations; }, [history.annotations, sync]);
  const editNotes = useCallback((edit: (items: Annotation[]) => Annotation[]) => {
    const before = sync.current;
    if (!before) return;
    const next = edit(before);
    if (next === before) return;
    sync.current = next;
    history.commit(next);
    persist(before, next);
  }, [history.commit, persist, sync]);

  const undo = useCallback(() => {
    if (!history.undoTarget) return;
    const before = history.annotations;
    history.undo();
    setSelectedId(null);
    void persist(before, history.undoTarget);
  }, [history.annotations, history.undo, history.undoTarget, persist]);

  const redo = useCallback(() => {
    if (!history.redoTarget) return;
    const before = history.annotations;
    history.redo();
    setSelectedId(null);
    void persist(before, history.redoTarget);
  }, [history.annotations, history.redo, history.redoTarget, persist]);

  const selectTool = useCallback((nextTool: AnnotationTool) => {
    toolModel.toggleTool(nextTool);
    setSelectedId(null);
  }, [toolModel]);

  const selected = useMemo(() => selectedId === null ? null :
    history.annotations.find((annotation) => annotation.id === selectedId && canEditAnnotation(tool, annotation.type)) ?? null, [history.annotations, selectedId, tool]);
  const refresh = useCallback(() => sync.invalidate?.(), [sync]);
  const displayedStyle = selected?.style ?? style;
  const updateStyle = useCallback((patch: Partial<AnnotationStyle>) => {
    const nextStyle = { ...displayedStyle, ...patch };
    setStyles((current) => ({ ...current, [tool]: nextStyle }));
    if (selected) commit(history.annotations.map((annotation) => annotation.id === selected.id ? { ...annotation, style: nextStyle, updatedAt: new Date().toISOString() } : annotation));
  }, [commit, displayedStyle, history.annotations, selected, tool]);

  const retry = useCallback(() => {
    const pending = retryRef.current;
    if (pending) void persist(pending.previous, pending.next);
  }, [persist]);
  const waitForWrites = useCallback(async () => {
    const queued = sync.queue;
    await queued;
    return { pending: sync.writes, failed: sync.failed.size, complete: sync.writes === 0 && sync.failed.size === 0 && retryRef.current === null };
  }, [sync]);

  useEffect(() => {
    retryRef.current = null;
    history.reset([]);
    setSaveState('loading');
    setSelectedId(null);
    if (!enabled) return;
    const controller = new AbortController();
    let reading = false;
    let dirty = true;
    let loaded = false;
    const refresh = () => {
      if (!dirty || reading || sync.writes || retryRef.current || controller.signal.aborted) return;
      const generation = sync.generation;
      dirty = false;
      reading = true;
      return listAnnotations(documentId, controller.signal).then((records) => {
        if (controller.signal.aborted || dirty || generation !== sync.generation) return;
        history.refresh(records);
        loaded = true;
        setSaveState('saved');
      }).catch(() => {
        if (!controller.signal.aborted && !loaded && generation === sync.generation) setSaveState('error');
      }).finally(() => {
        reading = false;
        refresh();
      });
    };
    sync.refresh = refresh;
    const invalidate = () => { dirty = true; return refresh(); };
    sync.invalidate = invalidate;
    const unsubscribe = subscribeWindowSyncMessage<AnnotationChange>(ANNOTATIONS_CHANGED, (change) => {
      if (change?.documentId === documentId && change.origin !== sync.origin && change.scope === accountScopedName('')) invalidate();
    });
    const onFocus = () => { if (!reading) invalidate(); };
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) onFocus(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onShow);
    refresh();
    return () => {
      controller.abort();
      sync.refresh = undefined;
      sync.invalidate = undefined;
      unsubscribe();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onShow);
    };
  }, [documentId, enabled, history.refresh, history.reset, sync]);

  useEffect(() => {
    if (!enabled) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [enabled, redo, undo]);

  return {
    annotations: history.annotations,
    editNotes,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    commit,
    undo,
    redo,
    tool,
    selectTool,
    toolModel,
    selectedId,
    setSelectedId,
    style,
    displayedStyle,
    updateStyle,
    saveState,
    canRetry: saveState === 'error' && retryRef.current !== null,
    refresh,
    retry,
    waitForWrites,
  };
}
