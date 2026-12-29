const plain = new URL('./assets/book-sticker-plain.svg', import.meta.url).href;
const graphics = [
  new URL('./assets/book-sticker-0.svg', import.meta.url).href,
  new URL('./assets/book-sticker-1.svg', import.meta.url).href,
  new URL('./assets/book-sticker-2.svg', import.meta.url).href,
  new URL('./assets/book-sticker-3.svg', import.meta.url).href,
  new URL('./assets/book-sticker-4.svg', import.meta.url).href,
  new URL('./assets/book-sticker-5.svg', import.meta.url).href,
  new URL('./assets/book-sticker-6.svg', import.meta.url).href,
  new URL('./assets/book-sticker-7.svg', import.meta.url).href,
  new URL('./assets/book-sticker-8.svg', import.meta.url).href,
  new URL('./assets/book-sticker-9.svg', import.meta.url).href,
  new URL('./assets/book-sticker-9-plus.svg', import.meta.url).href,
];

export function bookStickerGraphic(count: number | undefined) {
  return count === undefined ? plain : graphics[Math.min(count, 10)];
}
