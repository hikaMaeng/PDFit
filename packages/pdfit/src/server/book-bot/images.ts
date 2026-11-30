import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { BOOK_BOT_IMAGE_BYTES, type BookBotImage } from '../../common/protocol/book-bot/index.js';

export type BookBotImagePart = { type: 'image_url'; image_url: { url: string } };

export function bookBotImageFingerprint(images: BookBotImage[] | undefined): string | undefined {
  return images?.length ? createHash('sha256').update(JSON.stringify(images)).digest('hex') : undefined;
}

export async function prepareBookBotImages(images: BookBotImage[]) {
  const parts: BookBotImagePart[] = [];
  let tokens = 0;
  // Decode one image at a time so several large clipboard images do not peak together.
  for (const input of images) {
    const bytes = Buffer.from(input.base64, 'base64');
    if (!bytes.length || bytes.length > BOOK_BOT_IMAGE_BYTES || bytes.toString('base64') !== input.base64) throw new Error('Invalid encoded image');
    const image = sharp(bytes, { limitInputPixels: 24_000_000 });
    const metadata = await image.metadata();
    if (`image/${metadata.format}` !== input.mimeType || !metadata.width || !metadata.height || (metadata.pages ?? 1) > 1) {
      throw new Error('Invalid image format');
    }
    const { data, info } = await image.autoOrient().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data.toString('base64')}` } });
    tokens += Math.ceil(info.width / 32) * Math.ceil(info.height / 32) + 128;
  }
  return { parts, tokens };
}
