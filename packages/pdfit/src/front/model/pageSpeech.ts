import { fetchPageSpeech } from '../api/pageSpeech.js';
import type { PageSpeechError, PageSpeechRequest } from '../../common/protocol/ocr/speech.js';

type Playback =
  | { status: 'idle' | 'preparing' | 'playing' | 'paused' | 'ready' }
  | { status: 'failed'; error: PageSpeechError };

class PageSpeechModel {
  state: Playback = { status: 'idle' };
  private controller?: AbortController;
  private audio?: HTMLAudioElement;
  private url?: string;
  private version = 0;
  private readonly listeners = new Set<() => void>();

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
    if (this.state.status === 'idle') return;
    this.release();
    this.publish({ status: 'idle' });
  };

  stop = () => {
    if (!this.audio) { this.reset(); return; }
    this.audio.pause();
    this.audio.currentTime = 0;
    this.publish({ status: 'ready' });
  };

  pause = () => {
    if (!this.audio || this.state.status !== 'playing') return;
    this.audio.pause();
    this.publish({ status: 'paused' });
  };

  private release() {
    this.controller?.abort();
    this.controller = undefined;
    if (this.audio) {
      this.audio.onended = this.audio.onerror = null;
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.audio = undefined;
    }
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  private fail(error: PageSpeechError) {
    this.release();
    this.publish({ status: 'failed', error });
  }

  private async play(audio: HTMLAudioElement) {
    const fallback = this.state.status === 'paused' ? 'paused' : 'ready';
    this.publish({ status: 'playing' });
    const attempt = this.version;
    try { await audio.play(); }
    catch (error) {
      if (this.audio !== audio || this.version !== attempt) return;
      if (error instanceof DOMException && error.name === 'NotAllowedError') this.publish({ status: fallback });
      else this.fail('speech_failed');
    }
  }

  async start(input: PageSpeechRequest, fileRevision?: string | null) {
    if (this.state.status === 'preparing' || this.state.status === 'playing') return;
    if (this.audio) { await this.play(this.audio); return; }
    const controller = new AbortController();
    this.controller = controller;
    this.publish({ status: 'preparing' });
    try {
      const result = await fetchPageSpeech(input, fileRevision, controller.signal);
      if (controller.signal.aborted) return;
      this.controller = undefined;
      if (result.error) { this.fail(result.error); return; }
      this.url = URL.createObjectURL(result.audio);
      const audio = new Audio(this.url);
      this.audio = audio;
      audio.onended = () => this.stop();
      audio.onerror = () => this.fail('speech_failed');
      await this.play(audio);
    } catch {
      if (!controller.signal.aborted) this.fail('speech_failed');
    }
  }
}

export const pageSpeechModel = new PageSpeechModel();
