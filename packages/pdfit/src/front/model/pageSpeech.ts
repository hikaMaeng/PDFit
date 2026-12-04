import { fetchPageSpeech } from '../api/pageSpeech.js';
import { PAGE_SPEECH_MEDIA_TYPE, type PageSpeechError, type PageSpeechRequest } from '../../common/protocol/ocr/speech.js';
import { createMp3MediaSource } from './mp3MediaSource.js';

const MIN_BUFFER_SECONDS = 8;
const MIN_DELIVERY_SAMPLE_SECONDS = 2;
const MIN_DELIVERY_RATE = 1.25;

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

  get receivingAudio() { return this.controller !== undefined; }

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
    if (this.receivingAudio || !this.audio) { this.reset(); return; }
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
      this.audio.onended = this.audio.onerror = this.audio.onwaiting = null;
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

  private attachAudio(url: string) {
    this.url = url;
    const audio = new Audio(url);
    this.audio = audio;
    audio.onended = () => this.stop();
    audio.onerror = () => this.fail('speech_failed');
    return audio;
  }

  private async play(audio: HTMLAudioElement) {
    const preparing = this.state.status === 'preparing';
    const fallback = this.state.status === 'paused' ? 'paused' : 'ready';
    if (!preparing) this.publish({ status: 'playing' });
    const attempt = this.version;
    try {
      await audio.play();
      if (preparing && this.audio === audio && this.version === attempt) this.publish({ status: 'playing' });
    } catch (error) {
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
      const { signal } = controller;
      const streamMp3 = typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(PAGE_SPEECH_MEDIA_TYPE);
      let stream: { media: ReturnType<typeof createMp3MediaSource>; audio: HTMLAudioElement } | undefined;
      let firstAudio: { at: number; seconds: number } | undefined;
      let started = false;
      let ranOut = false;
      // See docs/api.md#page-read-aloud.
      const result = await fetchPageSpeech(input, fileRevision, signal, streamMp3 ? async (chunk) => {
        signal.throwIfAborted();
        if (!stream) {
          const media = createMp3MediaSource(signal);
          const audio = this.attachAudio(media.url);
          stream = { media, audio };
          audio.onwaiting = () => {
            if (!this.receivingAudio || this.state.status !== 'playing' || audio.currentTime <= 0) return;
            ranOut = true;
            audio.pause();
            this.publish({ status: 'preparing' });
          };
        }
        const buffered = await stream.media.append(chunk);
        if (started || signal.aborted || buffered <= 0) return;
        const now = performance.now();
        firstAudio ??= { at: now, seconds: buffered };
        const elapsed = (now - firstAudio.at) / 1000;
        if (buffered < MIN_BUFFER_SECONDS || elapsed < MIN_DELIVERY_SAMPLE_SECONDS ||
          buffered - firstAudio.seconds < elapsed * MIN_DELIVERY_RATE) return;

        started = true;
        void this.play(stream.audio);
      } : undefined);
      if (controller.signal.aborted) return;
      if (result.error) { this.fail(result.error); return; }
      stream?.media.finish();
      this.controller = undefined;
      if (result.audio) await this.play(this.attachAudio(URL.createObjectURL(result.audio)));
      else if (stream && (!started || ranOut)) await this.play(stream.audio);
      else if (this.state.status === 'ready') this.publish(this.state);
    } catch {
      if (!controller.signal.aborted) this.fail('speech_failed');
    }
  }
}

export const pageSpeechModel = new PageSpeechModel();
