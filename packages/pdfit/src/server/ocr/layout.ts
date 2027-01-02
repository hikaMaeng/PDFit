import { parsePageSpeechSentences } from '../../common/protocol/ocr/speech.js';
import { proseLines, removeGlosses } from '../page-speech/narration.js';
import { pageSpeechCandidates } from '../page-speech/prompt.js';
import { AiModelRequestError } from '../services/aiModelFailure.js';

export const layoutModel = 'pdfit-ocr-layout';
type Block = { kind: string; text: string; bbox: number[] };

function validBlock(block: unknown): block is Block {
  if (!block || typeof block !== 'object' || !('kind' in block) || typeof block.kind !== 'string' ||
    !('text' in block) || typeof block.text !== 'string' || !('bbox' in block)) return false;
  const box = block.bbox;
  return Array.isArray(box) && box.length === 4 && box.every(n => Number.isFinite(n) && n >= 0 && n <= 1000)
    && box[0] < box[2] && box[1] < box[3];
}

const prose = new Set(['list', 'text']);
const bullet = /[●○◉▪■□◆◇◦•‣▶▷➤]/gu;
const code = /^(?:\s*[#%>]|\s*(?:const|let|var)\s+\w+\s*=|\/\/|\/\*|import\s|from\s+\S+\s+import\s|def\s|class\s+\w+[:(]|pkg load\s)|\b(?:plt|np|cv2|torch)\.\w+\s*\(|\b\w+\s*=\s*[\w.]+\s*\(/imu;
const label = /^(?:[|｜]|[\[〔【](?:\[|유튜브)|(?:관련\s*)?chapter\s*\d+\b)|[|｜\]】〕]$/iu;
const link = /(?:[:：]\/\/|www\.|^(?:출처|source)\s*[:：]|[.,](?:png|jpe?g|gif)(?:$|\?)|^(?:width|height)\s*=\s*\d+)/iu;
const reference = /\[[^\]\n]*(?:et\.?\s+al\.?|,\s*(?:19|20)\d\d)[^\]\n]*\]\s*:/iu;
const ends = /[.!?。！？]["'”’」』)]*$/u;
const garbled = /\uFFFD|[A-Za-z]\d+[A-Za-z]\d|[a-z]\d[a-z]{2,}\b|[가-힣]\d[A-Za-z]{4,}|[a-z]{2,}\d[a-z]{2,}|[A-Z]{2,}[a-z]+\d[a-z]{2,}|[A-Z]{2,}[-_][a-z]{3,}|[A-Z]{2,}[a-z]{3,}[A-Z][a-z]+[A-Z][a-z]+|[가-힣]\d[a-z]{2,}(?:\s|$)/u;

// A small English gloss may be fused with both a Korean noun and its particle.
// Keep standalone words, identifiers (Phase1) and abbreviations (DCT).
function cleanGloss(text: string) {
  return removeGlosses(text)
    .replace(/([가-힣])[a-z]{4,}(?=[을를은는이가의와과에로만도])/gu, '$1')
    .replace(/([가-힣])[a-zA-Z]{3,}\d[a-zA-Z\d%]+(?=[가-힣])/gu, '$1')
    .replace(/([가-힣])(?:_[A-Za-z.]+(?:\s+[A-Za-z]+)?|[A-Za-z][a-z]{5,}|[A-Z][a-z]+[A-Z][a-z]+|[a-z]_)(?=\s*$)/gmu, '$1')
    .replace(/([가-힣])\.[a-z]{3,}[A-Z][a-z]+(?=[가-힣])/gu, '$1')
    .replace(/([가-힣])[.*][a-z]{5,}°?(?=[가-힣]|\s|$)/gu, '$1');
}

function readable(text: string, korean: boolean) {
  if (!text || code.test(text) || label.test(text) || reference.test(text) || link.test(text)) return [];
  if (/^[A-Za-z][A-Za-z ]+\(\s*[가-힣 ]+\)$/u.test(text.replace(/\s+/gu, ' '))) return [];
  if (korean && !/[가-힣]/u.test(text) && !ends.test(text)) return [];
  // English image labels between Korean lines can otherwise join the next sentence.
  const body = korean ? text.replace(/^[a-z]{8,} [A-Z][a-z]+[ \t]*\n(?:(?:로|으로|의|을|를) [^\n]*)?/gmu, '') : text;
  const cleaned = cleanGloss(body.normalize('NFC'))
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/[※†‡◆■□●◎★☆▪◇↑↓↔→←]/gu, ' ')
    .replace(/[“”"]/gu, '').replace(/？/gu, '?').replace(/！/gu, '!')
    .replace(/([?!.])(?=[가-힣])/gu, '$1 ').replace(/([?!])[~^:]+$/u, '$1');
  return pageSpeechCandidates(cleaned).filter(line => /\p{L}/u.test(line) && !garbled.test(line) && !link.test(line));
}

// Old scans and manual edits have no block geometry.
export function plainSpeech(source: string) {
  const korean = /[가-힣]{2}/u.test(source);
  return proseLines(source).flatMap(line => readable(line, korean));
}

function narrate(blocks: Block[]) {
  const korean = blocks.some(b => prose.has(b.kind) && /[가-힣]{2}/u.test(b.text));
  return blocks.flatMap(({ kind, text }) => {
    if (!prose.has(kind)) return [];
    const body = kind === 'list' ? text.replace(/^o(?=[A-Z]{2,}[가-힣])/gmu, '•')
      : text.replace(/^[A-Za-z][A-Za-z ]+\([가-힣 ]+\n[□ ]*[가-힣 ]+\)\s*/u, '').replace(/□/gu, ' ');
    return body.split(bullet).flatMap(part => {
      if (kind === 'list' && /[A-Z]{2,}[a-z]{3,}|[A-Z][a-z]-[a-z]+\d|[가-힣]\d\.?[A-Z][a-z]+/u.test(removeGlosses(part.replace(/\s+/gu, ' ')))) {
        // A damaged expansion can hide the acronym. Do not invent one.
        const tail = part.split(/[,，]\s*(?=[가-힣]{2,}\s)/u);
        if (tail.length === 1) return [];
        part = tail.at(-1)!;
      }
      return readable(part.trim(), korean);
    });
  });
}

function parseLayout(raw: string) {
  try { return JSON.parse(raw); }
  catch { return null; }
}

export function readLayout(raw: string): { text: string; sentences?: string[] } {
  const value = parseLayout(raw);
  if (value?.format !== 'pdfit-ocr-layout-v1' || typeof value.text !== 'string' ||
    !Array.isArray(value.blocks) || !value.blocks.every(validBlock) ||
    (!!value.text.trim() !== value.blocks.some((b: Block) => b.text.trim()))) {
    throw new AiModelRequestError('upstream-error', 'Invalid structured OCR response.');
  }
  const sentences = parsePageSpeechSentences(narrate(value.blocks));
  return { text: value.text.trim(), ...(sentences && { sentences }) };
}
