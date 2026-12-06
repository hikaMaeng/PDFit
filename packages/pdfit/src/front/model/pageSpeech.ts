import { fetchPageSpeech } from '../api/pageSpeech.js';
import { PAGE_SPEECH_MEDIA_TYPE, PAGE_SPEECH_OPENING_SENTENCES, type PageSpeechError, type PageSpeechProgress, type PageSpeechRequest, type PageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { createMp3MediaSource } from './mp3MediaSource.js';

type Playback =
  | { status: 'idle' | 'preparing' | 'playing' | 'paused' | 'ready' }
  | { status: 'failed'; error: PageSpeechError };

type PlaybackHooks = {
  onScript(script: PageSpeechScript): void;
  onAudioReady?(scriptRevision: string, id: string): void;
  onReceived(): void;
  onEnded(): boolean;
};

export type SpeechSynthesisState = PageSpeechProgress['state'] | 'pending' | 'cancelled';
export type SpeechLinePlayback = 'playing' | 'paused' | 'played';
type SpeechLines = {
  synthesis: SpeechSynthesisState[];
  ends: number[];
  bufferedEnd: number;
  completed: number;
  active?: number;
};

type AudioPage = {
  key: string;
  controller: AbortController;
  loading?: Promise<void>;
  media?: ReturnType<typeof createMp3MediaSource>;
  audio?: HTMLAudioElement;
  url?: string;
  script?: PageSpeechScript;
  hooks?: PlaybackHooks;
  chunks: number;
  lines: SpeechLines;
  playing?: boolean;
  done?: boolean;
  error?: PageSpeechError;
  interrupted?: boolean;
};

const pageKey = ({ folder, filename, pageIndex, revision }: PageSpeechRequest, fileRevision?: string | null) =>
  JSON.stringify([folder, filename, pageIndex, revision, fileRevision]);
const createAudioPage = (key: string): AudioPage => ({
  key, controller: new AbortController(), chunks: 0,
  lines: { synthesis: [], ends: [], bufferedEnd: 0, completed: 0 },
});

class PageSpeechModel {
  state: Playback = { status: 'idle' };
  private current?: AudioPage;
  private next?: AudioPage;
  private version = 0;
  private lineVersion = 0;
  private readonly listeners = new Set<() => void>();
  private readonly lineListeners = new Set<() => void>();

  get script() { return this.current?.script; }
  get receivingAudio() { return this.current !== undefined && !this.current.done && !this.current.error && !this.current.interrupted; }
  get audioProgress() {
    const synthesis = this.current?.lines.synthesis;
    return this.receivingAudio && synthesis?.length
      ? { received: synthesis.filter((state) => state === 'received').length, total: synthesis.length } : undefined;
  }

  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getLineVersion = () => this.lineVersion;
  subscribeLines = (listener: () => void) => {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  };

  getLine(scriptRevision: string | null | undefined, index: number): { synthesis: SpeechSynthesisState; playback?: SpeechLinePlayback } {
    const page = this.current;
    if (!page?.script || page.script.scriptRevision !== scriptRevision) return { synthesis: 'pending' };
    const { synthesis, completed, active } = page.lines;
    const playback = index < completed ? 'played'
      : index === active && (this.state.status === 'playing' || this.state.status === 'paused') ? this.state.status : undefined;
    return { synthesis: synthesis[index] ?? 'pending', playback };
  }

  private publishLines() {
    this.lineVersion++;
    this.lineListeners.forEach((listener) => listener());
  }

  private updateCursor(page: AudioPage) {
    if (this.current !== page || !page.audio || (this.state.status !== 'playing' && this.state.status !== 'paused')) return;
    const { lines } = page;
    const time = page.audio.currentTime;
    const next = lines.ends.findIndex((end) => time < end);
    const completed = next < 0 ? lines.ends.length : next;
    const active = time < lines.bufferedEnd ? completed
      : !page.media && page.script?.sentences.length === 1 && !page.audio.ended ? 0 : undefined;
    if (completed === lines.completed && active === lines.active) return;
    lines.completed = completed;
    lines.active = active;
    this.publishLines();
  }

  private publish(state: Playback) {
    const previous = this.state.status;
    this.state = state;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
    if (previous !== state.status) this.publishLines();
  }

  reset = () => {
    this.cancelPrefetch();
    const page = this.current;
    this.current = undefined;
    if (page) this.release(page);
    if (this.state.status !== 'idle') this.publish({ status: 'idle' });
    else if (page) this.publishLines();
  };

  stop = () => {
    const page = this.current;
    if (!page?.script) { this.reset(); return; }
    this.cancelPrefetch();
    page.hooks = undefined;
    if (page.done && page.audio) {
      page.audio.pause();
      page.audio.currentTime = 0;
      this.publish({ status: 'ready' });
    } else {
      page.interrupted = true;
      this.cancelUnfinishedLines(page);
      this.release(page);
      this.publish({ status: 'idle' });
    }
  };

  pause = () => {
    if (!this.current?.audio || this.state.status !== 'playing') return;
    this.current.audio.pause();
    this.publish({ status: 'paused' });
  };

  cancelPrefetch() {
    if (this.next) this.release(this.next);
    this.next = undefined;
  }

  private release(page: AudioPage) {
    page.controller.abort();
    if (page.audio) {
      page.audio.onended = page.audio.onerror = page.audio.ontimeupdate = null;
      page.audio.pause();
      page.audio.removeAttribute('src');
      page.audio.load();
    }
    if (page.url) URL.revokeObjectURL(page.url);
  }

  private cancelUnfinishedLines(page: AudioPage) {
    for (const [index, state] of page.lines.synthesis.entries()) {
      if (state === 'requested') page.lines.synthesis[index] = 'cancelled';
    }
  }

  private fail(page: AudioPage, error: PageSpeechError) {
    page.error = error;
    if (this.current === page) {
      this.cancelPrefetch();
      this.cancelUnfinishedLines(page);
      this.release(page);
      this.publish({ status: 'failed', error });
    } else {
      this.release(page);
      if (this.next === page) this.next = undefined;
    }
  }

  private attachAudio(page: AudioPage, url: string) {
    page.url = url;
    const audio = new Audio(url);
    page.audio = audio;
    audio.ontimeupdate = () => this.updateCursor(page);
    audio.onerror = () => this.fail(page, 'speech_failed');
    audio.onended = () => {
      if (this.current !== page) return;
      page.lines.completed = page.script?.sentences.length ?? page.chunks;
      page.lines.active = undefined;
      if (page.hooks?.onEnded()) this.publish({ status: 'preparing' });
      else this.stop();
    };
  }

  private async play(page: AudioPage) {
    const { audio } = page;
    if (!audio || page.playing || this.current !== page) return;
    page.playing = true;
    try {
      await audio.play();
      if (this.current === page && !page.controller.signal.aborted && !audio.paused) {
        this.publish({ status: 'playing' });
        this.updateCursor(page);
      }
    } catch (error) {
      if (this.current !== page || page.controller.signal.aborted) return;
      if (error instanceof DOMException && error.name === 'NotAllowedError') this.publish({ status: 'ready' });
      else this.fail(page, 'speech_failed');
    } finally {
      page.playing = false;
    }
  }

  private playWhenReady(page: AudioPage) {
    if (this.current !== page || this.state.status !== 'preparing') return;
    const opening = Math.min(PAGE_SPEECH_OPENING_SENTENCES, page.script?.sentences.length ?? PAGE_SPEECH_OPENING_SENTENCES);
    // Only the ordered chunk markers confirm that the audio reached the browser buffer.
    if (page.done || (page.media && page.chunks >= opening && page.lines.bufferedEnd > 0)) {
      void this.play(page);
    }
  }

  private async load(page: AudioPage, input: PageSpeechRequest, revision?: string | null) {
    const { signal } = page.controller;
    const mp3 = typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(PAGE_SPEECH_MEDIA_TYPE);
    try {
      const result = await fetchPageSpeech(input, revision, signal, mp3 ? async (chunk) => {
        signal.throwIfAborted();
        if (!page.media) {
          page.media = createMp3MediaSource(signal);
          this.attachAudio(page, page.media.url);
        }
        page.lines.bufferedEnd = await page.media.append(chunk);
      } : undefined, {
        onScript: (script) => {
          page.script = script;
          page.lines.synthesis = script.sentences.map(() => 'pending');
          if (this.current !== page) return;
          this.publish(this.state);
          this.publishLines();
          page.hooks?.onScript(script);
        },
        onChunk: () => {
          page.lines.synthesis[page.chunks] = 'received';
          page.chunks++;
          if (page.media) page.lines.ends.push(page.lines.bufferedEnd);
          if (this.current === page) {
            this.publishLines();
            this.updateCursor(page);
            this.playWhenReady(page);
          }
        },
        onProgress: ({ index, state }) => {
          if (index >= page.lines.synthesis.length) return;
          page.lines.synthesis[index] = state;
          const id = page.script?.lineIds?.[index];
          if (state === 'received' && id && page.script && !page.script.audioReady?.includes(id)) {
            page.script = { ...page.script, audioReady: [...(page.script.audioReady ?? []), id] };
            page.hooks?.onAudioReady?.(page.script.scriptRevision, id);
          }
          if (this.current === page) this.publishLines();
        },
      });
      if (signal.aborted) return;
      if (result.error) { this.fail(page, result.error); return; }
      page.done = true;
      page.media?.finish();
      if (result.audio) this.attachAudio(page, URL.createObjectURL(result.audio));
      if (this.current !== page) return;
      this.publish(this.state);
      page.hooks?.onReceived();
      this.playWhenReady(page);
    } catch {
      if (!signal.aborted) this.fail(page, 'speech_failed');
    }
  }

  prefetch(input: PageSpeechRequest, fileRevision?: string | null) {
    const key = pageKey(input, fileRevision);
    if (this.next?.key === key || this.current?.key === key) return;
    this.cancelPrefetch();
    const page = createAudioPage(key);
    this.next = page;
    page.loading = this.load(page, input, fileRevision);
  }

  async start(input: PageSpeechRequest, fileRevision?: string | null, hooks?: PlaybackHooks) {
    const key = pageKey(input, fileRevision);
    if (this.current?.key === key && !this.current.error && !this.current.interrupted) {
      if (this.state.status === 'preparing' || this.state.status === 'playing') return;
      this.current.hooks = hooks;
      if (this.current.script) hooks?.onScript(this.current.script);
      if (this.current.done) hooks?.onReceived();
      if (this.state.status === 'ready') {
        this.current.lines.completed = 0;
        this.current.lines.active = undefined;
      }
      await this.play(this.current);
      return;
    }
    if (this.current) this.release(this.current);
    const prepared = this.next?.key === key ? this.next : undefined;
    if (prepared) this.next = undefined;
    else this.cancelPrefetch();
    const page = prepared ?? createAudioPage(key);
    this.current = page;
    page.hooks = hooks;
    this.publish({ status: 'preparing' });
    this.publishLines();
    if (page.script) hooks?.onScript(page.script);
    if (page.done) hooks?.onReceived();
    this.playWhenReady(page);
    await (page.loading ??= this.load(page, input, fileRevision));
  }
}

export const pageSpeechModel = new PageSpeechModel();
