import type { MetadataStore } from '../../shared/index.js';
import { thumbnailSourceStamp } from './thumbnailStore.js';

// One per mounted account. Only remember representations actually sent. A
// generation change also fences sends that finish after an edit or a move.
export class ThumbnailValidators {
  private readonly sent = new Map<string, string>();
  private generation = 0;

  constructor(private readonly source: NonNullable<MetadataStore['thumbnailSource']>) {}

  invalidate() {
    this.generation++;
    this.sent.clear();
  }

  async check(folder: string, filename: string, stamp: string) {
    const generation = this.generation;
    const book = await this.source(folder, filename);
    if (!book || generation !== this.generation ||
        thumbnailSourceStamp(Date.parse(book.modified_at), book.size) !== stamp) return null;
    const key = JSON.stringify([folder, filename, stamp]);
    return {
      tag: this.sent.get(key),
      remember: (tag: string) => {
        if (generation !== this.generation) return;
        this.sent.delete(key);
        if (this.sent.size >= 4096) this.sent.delete(this.sent.keys().next().value!);
        this.sent.set(key, tag);
      },
    };
  }
}
