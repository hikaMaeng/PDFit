import type { LibrarianImage } from '../../common/protocol/librarian/index.js';

// Snapshot the clipboard during paste. The file and item lists often overlap.
export function clipboardImages(data: DataTransfer): File[] {
  const files = Array.from(data.files).filter(file => file.type.startsWith('image/'));
  if (files.length) return files;
  return Array.from(data.items).flatMap(item => {
    const file = item.kind === 'file' && item.type.startsWith('image/') ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}

const limit = 3_000_000;

export async function readImage(file: File, pasted: boolean, invalid: string): Promise<LibrarianImage> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size) throw new Error(invalid);
  let blob: Blob = file;
  let name = file.name || 'image.' + file.type.slice(6);
  if (file.size > limit && pasted) {
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context) throw new Error(invalid);
      for (let edge = 2560; edge >= 640 && blob.size > limit; edge /= 2) {
        const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          result => result ? resolve(result) : reject(new Error(invalid)), 'image/webp', 0.9));
      }
      name = name.replace(/\.[^.]*$/, '') + '.' + blob.type.slice(6);
    } finally { bitmap.close(); }
  }
  if (blob.size > limit) throw new Error(invalid);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(invalid));
    reader.onload = () => {
      const base64 = typeof reader.result === 'string' && reader.result.split(',', 2)[1];
      if (!base64) return reject(new Error(invalid));
      resolve({ name: name.slice(0, 200), mimeType: blob.type as LibrarianImage['mimeType'], base64 });
    };
    reader.readAsDataURL(blob);
  });
}
