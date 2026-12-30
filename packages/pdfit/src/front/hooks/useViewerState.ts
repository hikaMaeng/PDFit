import { useCallback, useEffect, useMemo, useState } from 'react';
import { viewerStateApi, type ViewerStatePayload } from '../api/viewerState.js';
import { IndicatorVisibility } from '../model/indicatorVisibility.js';
import { ReadingPosition, type Position, type PositionStore } from '../model/readingPosition.js';
import { VIEWER_REOPENED } from '../viewer/openViewer.js';

export function useReadingPosition<T extends Position>(store: PositionStore<T>, move: (page: number) => void, enabled = true) {
  const { read } = store;
  const [loaded, setLoaded] = useState<{ read: PositionStore<T>['read']; state: T | null; failed: boolean }>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    read().then(state => {
      if (active) setLoaded({ read, state, failed: false });
    }).catch(() => {
      if (active) setLoaded({ read, state: null, failed: true });
    });
    return () => { active = false; };
  }, [read, enabled]);

  const stateLoaded = enabled && loaded?.read === read;
  const savedState = stateLoaded ? loaded.state : null;
  const stateLoadFailed = stateLoaded && loaded.failed;
  const position = useMemo(() => new ReadingPosition(store, savedState), [store, savedState]);

  useEffect(() => {
    if (!stateLoaded) return;
    const hide = () => { position.cancelRead(); position.backgroundFlush(); };
    const resume = () => { if (!document.hidden) void position.resume(move); };
    const visibility = () => document.hidden ? hide() : resume();
    const show = (event: PageTransitionEvent) => { if (event.persisted) resume(); };
    // Two devices can both remain visible without a focus or visibility transition.
    const timer = window.setInterval(resume, 10_000);
    window.addEventListener('focus', resume);
    window.addEventListener(VIEWER_REOPENED, resume);
    window.addEventListener('pageshow', show);
    window.addEventListener('beforeunload', hide);
    window.addEventListener('pagehide', hide);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', resume);
      window.removeEventListener(VIEWER_REOPENED, resume);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('beforeunload', hide);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', visibility);
      hide();
    };
  }, [position, stateLoaded, move]);

  const reportState = useCallback((state: T, immediate?: boolean) => {
    if (!document.hidden || immediate) return position.report(state, immediate);
  }, [position]);
  return { savedState, stateLoaded, stateLoadFailed, reportState, navigate: position.navigate };
}

export function useViewerState(folder: string, filename: string, driveFileId: string | null | undefined,
  revision: string | null | undefined, move: (page: number) => void, enabled: boolean) {
  const read = useCallback(() => viewerStateApi.get(folder, filename, driveFileId), [driveFileId, folder, filename]);
  const store = useMemo(() => ({
    read,
    save: (state: ViewerStatePayload) => viewerStateApi.save(folder, filename, state, driveFileId, revision),
  }), [driveFileId, folder, filename, read, revision]);
  const position = useReadingPosition(store, move, enabled && !!folder && !!filename);
  const indicatorVisibility = useMemo(() => new IndicatorVisibility(position.savedState?.showIndicators,
    visible => viewerStateApi.saveIndicators(folder, filename, visible, driveFileId)),
    [folder, filename, driveFileId, position.savedState]);
  return { ...position, indicatorVisibility };
}
