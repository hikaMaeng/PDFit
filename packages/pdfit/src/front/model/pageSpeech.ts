import { fetchPageSpeech } from '../api/pageSpeech.js';
import { PAGE_SPEECH_MEDIA_TYPE, type PageSpeechError, type PageSpeechRequest, type PageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { createMp3MediaSource } from './mp3MediaSource.js';

type Playback =
  | { status: 'idle' | 'preparing' | 'playing' | 'paused' | 'ready' }
  | { status: 'failed'; error: PageSpeechError };

type PlaybackHooks = {
  onScript(script: PageSpeechScript): void;
  onReceived(): void;
  onEnded(): boolean;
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
  resumeAt: number;
  openingBuffered?: boolean;
  playing?: boolean;
  done?: boolean;
  error?: PageSpeechError;
};

const pageKey = ({ folder, filename, pageIndex, revision }: PageSpeechRequest, fileRevision?: string | null) =>
  JSON.stringify([folder, filename, pageIndex, revision, fileRevision]);
const OPENING_BUFFER_SECONDS = 0.25;

class PageSpeechModel {
  state: Playback = { status: 'idle' };
  private current?: AudioPage;
  private next?: AudioPage;
  private version = 0;
  private readonly listeners = new Set<() => void>();

  get script() { return this.current?.script; }
  get receivingAudio() { return this.current !== undefined && !this.current.done && !this.current.error; }

  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(state: Playback) {
    this.state = state;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  reset = () => {
    this.cancelPrefetch();
    const page = this.current;
    this.current = undefined;
    if (page) this.release(page);
    if (this.state.status !== 'idle') this.publish({ status: 'idle' });
  };

  stop = () => {
    const page = this.current;
    if (!page?.done || !page.audio) { this.reset(); return; }
    this.cancelPrefetch();
    page.hooks = undefined;
    page.audio.pause();
    page.audio.currentTime = 0;
    this.publish({ status: 'ready' });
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
      page.audio.onended = page.audio.onerror = page.audio.onwaiting = null;
      page.audio.pause();
      page.audio.removeAttribute('src');
      page.audio.load();
    }
    if (page.url) URL.revokeObjectURL(page.url);
  }

  private fail(page: AudioPage, error: PageSpeechError) {
    page.error = error;
    if (this.current === page) {
      this.reset();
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
    audio.onerror = () => this.fail(page, 'speech_failed');
    audio.onended = () => {
      if (this.current !== page) return;
      if (page.hooks?.onEnded()) this.publish({ status: 'preparing' });
      else this.stop();
    };
    audio.onwaiting = () => {
      if (this.current !== page || page.done || this.state.status !== 'playing' || audio.currentTime <= 0) return;
      // After an underrun, let two more complete sentences accumulate before restarting.
      page.resumeAt = page.chunks + 2;
      audio.pause();
      this.publish({ status: 'preparing' });
    };
  }

  private async play(page: AudioPage) {
    const { audio } = page;
    if (!audio || page.playing || this.current !== page) return;
    page.playing = true;
    try {
      await audio.play();
      if (this.current === page && !audio.paused) this.publish({ status: 'playing' });
    } catch (error) {
      if (this.current !== page) return;
      if (error instanceof DOMException && error.name === 'NotAllowedError') this.publish({ status: 'ready' });
      else this.fail(page, 'speech_failed');
    } finally {
      page.playing = false;
    }
  }

  private playWhenReady(page: AudioPage) {
    const ready = page.done || page.chunks >= page.resumeAt || (page.resumeAt === 1 && page.openingBuffered);
    if (this.current === page && this.state.status === 'preparing' && ready) {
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
        const buffered = await page.media.append(chunk);
        if (!page.openingBuffered && buffered >= OPENING_BUFFER_SECONDS) {
          page.openingBuffered = true;
          this.playWhenReady(page);
        }
      } : undefined, {
        onScript: (script) => {
          page.script = script;
          if (this.current !== page) return;
          this.publish(this.state);
          page.hooks?.onScript(script);
        },
        onChunk: () => { page.chunks++; this.playWhenReady(page); },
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
    const page: AudioPage = { key, controller: new AbortController(), chunks: 0, resumeAt: 1 };
    this.next = page;
    page.loading = this.load(page, input, fileRevision);
  }

  async start(input: PageSpeechRequest, fileRevision?: string | null, hooks?: PlaybackHooks) {
    const key = pageKey(input, fileRevision);
    if (this.current?.key === key) {
      if (this.state.status === 'preparing' || this.state.status === 'playing') return;
      this.current.hooks = hooks;
      if (this.current.script) hooks?.onScript(this.current.script);
      if (this.current.done) hooks?.onReceived();
      await this.play(this.current);
      return;
    }
    if (this.current) this.release(this.current);
    const prepared = this.next?.key === key ? this.next : undefined;
    if (prepared) this.next = undefined;
    else this.cancelPrefetch();
    const page = prepared ?? { key, controller: new AbortController(), chunks: 0, resumeAt: 1 };
    this.current = page;
    page.hooks = hooks;
    this.publish({ status: 'preparing' });
    if (page.script) hooks?.onScript(page.script);
    if (page.done) hooks?.onReceived();
    this.playWhenReady(page);
    await (page.loading ??= this.load(page, input, fileRevision));
  }
}

export const pageSpeechModel = new PageSpeechModel();
