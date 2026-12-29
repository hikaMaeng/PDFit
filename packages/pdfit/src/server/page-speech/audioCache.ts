import { createLibraryPathCheck } from '../services/filesystem.js';
import { hostname } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PAGE_SPEECH_MAX_AUDIO_BYTES, type StoredPageSpeechScript } from '../../common/protocol/ocr/speech.js';
import type { SpeechEndpoint } from './synthesis.js';

export function speechLineIds(script?: StoredPageSpeechScript): string[] {
  if (!script?.sentences) return [];
  // Old scripts get repeatable IDs until the next write saves them explicitly.
  return script.lineIds ?? script.sentences.map((_, index) => {
    const hash = createHash('sha256').update(JSON.stringify([script.scriptRevision, index])).digest('hex');
    return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
  });
}

export function speechAudioProfile({ baseUrl, model, voice, headers, cacheKey }: SpeechEndpoint) {
  const endpoint = [baseUrl.replace(/\/$/, ''), model, voice];
  const profile = cacheKey ? [...endpoint, cacheKey, Object.entries(headers ?? {}).sort()] : endpoint;
  return createHash('sha256').update(JSON.stringify(profile)).digest('hex');
}

export function createPageSpeechAudioCache(root: string, catalog?: import('../postgres/readerCatalog.js').ReaderCatalog) {
  // A model profile identifies the bytes. Presence also depends on the storage location.
  const location = createHash('sha256').update(JSON.stringify([hostname(), path.resolve(root)])).digest('hex');
  const storageProfile = (profile: string) => location + ':' + profile;
  function file(id: string, profile: string) {
    return path.join(root, id, `${profile}.mp3`);
  }
  function missing(error: NodeJS.ErrnoException) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
  return {
    storageProfile,
    async ready(ids: string[], profile: string) {
      if (catalog) return catalog.ready(ids, storageProfile(profile));
      const cached = await Promise.all(ids.map(async (id) => {
        const stat = await fs.stat(file(id, profile)).catch(missing);
        return stat?.isFile() && stat.size > 0 && stat.size <= PAGE_SPEECH_MAX_AUDIO_BYTES;
      }));
      return ids.filter((_, index) => cached[index]);
    },
    async read(id: string, profile: string) {
      const data = await fs.readFile(file(id, profile)).catch(missing);
      const valid = !!data?.length && data.length <= PAGE_SPEECH_MAX_AUDIO_BYTES;
      if (catalog) await catalog.audio(id, storageProfile(profile), valid);
      return valid ? data : null;
    },
    async write(id: string, profile: string, data: Buffer) {
      const target = file(id, profile);
      const temp = `${target}.${randomUUID()}.tmp`;
      await fs.mkdir(path.dirname(target), { recursive: true });
      try {
        await fs.writeFile(temp, data);
        await fs.rename(temp, target);
        await catalog?.audio(id, storageProfile(profile), true);
      } finally {
        await fs.rm(temp, { force: true });
      }
    },
    async clean() {
      await catalog?.cleanAudio(async id => {
        if (!/^[\da-f-]{36}$/i.test(id)) return;
        const directory = path.join(root, id);
        const check = createLibraryPathCheck(root);
        await check(directory, true);
        for (const entry of await fs.readdir(directory, {withFileTypes:true}).catch(missing) ?? []) {
          if (!entry.isFile() || !/^[a-f0-9]{64}\.mp3$/i.test(entry.name)) continue;
          const target = path.join(directory,entry.name);
          await check(target,true);
          await fs.unlink(target).catch(missing);
        }
        await fs.rmdir(directory).catch(error => { if (error.code !== 'ENOTEMPTY') missing(error); });
      });
    },
    async remove(ids: string[]) {
      if (catalog) return catalog.removeAudio(ids);
      await Promise.all(ids.map((id) => fs.rm(path.join(root, id), { recursive: true, force: true })));
    },
  };
}

export type PageSpeechAudioCache = ReturnType<typeof createPageSpeechAudioCache>;
