import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Pose } from '@comicai/core/poses';
let catalog: Promise<Pose[]> | undefined;

export function comicPoses(): Promise<Pose[]> {
  // The standalone Docker image verifies and installs this catalog. Other hosts can omit it.
  catalog ??= readFile(path.resolve('/app/study-poses/catalog.json'), 'utf8').then((raw: string) => {
    const items: unknown = JSON.parse(raw).items;
    return Array.isArray(items) ? items.filter((item): item is Pose =>
      item && ['id', 'title', 'angle', 'prompt'].every(key => typeof item[key] === 'string')) : [];
  }).catch(() => []);
  return catalog;
}
