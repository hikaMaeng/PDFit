import type { FavoriteColor, FavoritePagesState } from '../../common/protocol/favoritePages.js';
import { pageRevisionHeaders } from '../api/pageRevision.js';
import { Emitter } from './Emitter.js';

export class FavoritePages extends Emitter {
  private readonly url: string;
  private request = 0;
  pages: readonly number[] = [];
  colors: FavoritePagesState['colors'] = {};
  loaded = false;
  saving = false;
  failed = false;

  constructor(folder: string, filename: string, private readonly revision: string) {
    super();
    this.url = `/api/viewer-state/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}/favorite-pages?colors=1`;
  }

  refresh = () => this.sync();

  toggle(page: number) {
    if (!this.loaded || !Number.isInteger(page) || page < 1) return;
    return this.sync({ page, favorite: !this.pages.includes(page) });
  }

  setColor(page: number, color: FavoriteColor) {
    if (!this.loaded || !Number.isInteger(page) || page < 1) return;
    return this.sync({ page, favorite: true, color });
  }

  private async sync(change?: { page: number; favorite: boolean; color?: FavoriteColor }) {
    if (this.saving) return;
    const request = ++this.request;
    if (change) {
      this.saving = true;
      this.emit();
    }
    try {
      const response = await fetch(this.url, {
        cache: 'no-store', signal: AbortSignal.timeout(15000),
        ...change && {
          method: 'PUT', keepalive: true,
          headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(this.revision) },
          body: JSON.stringify(change),
        },
      });
      if (!response.ok) throw new Error(String(response.status));
      const state: FavoritePagesState | number[] = await response.json();
      if (request !== this.request) return;
      const { pages, colors } = Array.isArray(state) ? { pages: state, colors: {} } : state;
      this.pages = pages.sort((a, b) => a - b);
      this.colors = colors;
      this.loaded = true;
      this.failed = false;
    } catch {
      if (request === this.request) this.failed = true;
    } finally {
      if (request === this.request) {
        this.saving = false;
        this.emit();
      }
    }
  }
}
