import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Annotation, AnnotationStyle, AnnotationTool } from '../../../common/protocol/annotations/index.js';
import { createAnnotation, deleteAnnotation, listAnnotations, updateAnnotation } from '../../api/annotations.js';
import { useAnnotationHistory } from '../../annotation/history.js';
import { DEFAULT_ANNOTATION_STYLE } from '../../annotation/model.js';
import { ViewerToolModel } from '../../viewer/toolModel.js';
import { pageRevisionFromUrl } from '../../api/pageRevision.js';

export type AnnotationSaveState = 'loading' | 'saving' | 'saved' | 'error';

/** Owns annotation tools, history, persistence, selection, and keyboard shortcuts. */
export function usePdfAnnotations(documentId: string, revision = documentId, enabled = true) {
  const history = useAnnotationHistory();
  const toolModel = useMemo(() => new ViewerToolModel(), [documentId]);
  useSyncExternalStore(toolModel.subscribe, toolModel.getVersion, toolModel.getVersion);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [style, setStyle] = useState<AnnotationStyle>(DEFAULT_ANNOTATION_STYLE);
  const [saveState, setSaveState] = useState<AnnotationSaveState>('loading');
  const retryRef = useRef<{ previous: Annotation[]; next: Annotation[] } | null>(null);

  const persist = useCallback(async (previous: Annotation[], next: Annotation[]) => {
    const saving = { previous, next };
    retryRef.current = saving;
    const fileRevision = pageRevisionFromUrl(revision);
    setSaveState('saving');
    const previousById = new Map(previous.map((annotation) => [annotation.id, annotation]));
    const nextById = new Map(next.map((annotation) => [annotation.id, annotation]));
    try {
      await Promise.all([
        ...next.filter((annotation) => !previousById.has(annotation.id)).map((annotation) => createAnnotation(annotation, fileRevision)),
        ...next.filter((annotation) => {
          const previousAnnotation = previousById.get(annotation.id);
          return previousAnnotation && previousAnnotation !== annotation && JSON.stringify(previousAnnotation) !== JSON.stringify(annotation);
        }).map((annotation) => updateAnnotation(annotation, fileRevision)),
        ...previous.filter((annotation) => !nextById.has(annotation.id)).map((annotation) => deleteAnnotation(annotation.id)),
      ]);
      if (retryRef.current === saving) {
        retryRef.current = null;
        setSaveState('saved');
      }
    } catch {
      if (retryRef.current === saving) setSaveState('error');
    }
  }, [revision]);

  const commit = useCallback((next: Annotation[], previous?: Annotation[]) => {
    const before = previous ?? history.annotations;
    if (previous) history.commitPreview(previous); else history.commit(next);
    void persist(before, next);
  }, [history.annotations, history.commit, history.commitPreview, persist]);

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
    if (toolModel.getTool() === 'highlight') setStyle({ color: '#facc15', opacity: 0.35, strokeWidth: 1, fillColor: null });
  }, [toolModel]);

  const selected = history.annotations.find((annotation) => annotation.id === selectedId) ?? null;
  const displayedStyle = selected?.style ?? style;
  const updateStyle = useCallback((patch: Partial<AnnotationStyle>) => {
    const nextStyle = { ...displayedStyle, ...patch };
    setStyle(nextStyle);
    if (selectedId) commit(history.annotations.map((annotation) => annotation.id === selectedId ? { ...annotation, style: nextStyle, updatedAt: new Date().toISOString() } : annotation));
  }, [commit, displayedStyle, history.annotations, selectedId]);

  const retry = useCallback(() => {
    const pending = retryRef.current;
    if (pending) void persist(pending.previous, pending.next);
  }, [persist]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    retryRef.current = null;
    history.reset([]);
    setSaveState('loading');
    setSelectedId(null);
    void listAnnotations(documentId).then((loaded) => {
      if (!active) return;
      history.reset(loaded);
      setSaveState('saved');
    }).catch(() => { if (active) setSaveState('error'); });
    return () => { active = false; };
  }, [documentId, enabled, history.reset, revision]);

  useEffect(() => {
    if (!enabled) return;
    const handleKey = (event: KeyboardEvent) => {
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
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    commit,
    undo,
    redo,
    tool: toolModel.getTool(),
    selectTool,
    clipPanelOpen: toolModel.isClipPanelOpen(),
    finishClipSelection: toolModel.finishClipSelection,
    closeClipPanel: toolModel.closeClipPanel,
    selectedId,
    setSelectedId,
    style,
    displayedStyle,
    updateStyle,
    saveState,
    canRetry: saveState === 'error' && retryRef.current !== null,
    retry,
  };
}
