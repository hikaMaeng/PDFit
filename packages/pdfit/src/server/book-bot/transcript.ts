import type { BookBotTranscriptPart } from '../../common/protocol/book-bot/transcript.js';
import type { AiChatToolCall } from '../services/aiModelRequest.js';
import { filterBookBotAnswerDeltas } from './answerText.js';

export type BookBotToolDetail = Pick<Extract<BookBotTranscriptPart, { kind: 'tool' }>, 'status' | 'result' | 'page' | 'resultCount'>;

// See docs/book-bot.md#tool-calls-in-the-viewer.
export function createBookBotTranscript(emit: (part: BookBotTranscriptPart) => void, stripTitle: boolean, labels?: ReadonlyMap<string, string>) {
  const parts = new Map<number, BookBotTranscriptPart>();
  const positions = new WeakMap<AiChatToolCall, number>();
  let nextIndex = 0;
  let roundStart = 0;

  const append = (kind: 'text' | 'thinking', index: number, text: string) => {
    if (!text) return;
    const previous = parts.get(index);
    const part = { kind, index, text } as const;
    parts.set(index, previous?.kind === kind ? { ...part, text: previous.text + text } : part);
    emit(part);
  };
  const tool = (call: AiChatToolCall, detail: BookBotToolDetail) => {
    const index = positions.get(call);
    if (index === undefined || !call.function.name.trim()) return;
    const part = { kind: 'tool', index, name: labels?.get(call.function.name) ?? call.function.name,
      arguments: detail.status === undefined ? undefined : call.function.arguments, ...detail } as const;
    parts.set(index, part);
    emit(part);
  };

  return {
    round() {
      roundStart = nextIndex;
      let index = -1;
      let channel: 'text' | 'thinking' | undefined;
      let checkTitle = stripTitle;
      let blocked = false;
      let prefix = '';
      const visible = filterBookBotAnswerDeltas((chunk) => {
        if (checkTitle) {
          prefix = (prefix + chunk).trimStart();
          const upper = prefix.slice(0, 6).toUpperCase();
          if (upper.length < 6 && 'TITLE:'.startsWith(upper)) return;
          if (upper === 'TITLE:') {
            const newline = prefix.indexOf('\n');
            if (newline === -1) return;
            chunk = prefix.slice(newline + 1);
          } else chunk = prefix;
          checkTitle = false;
          prefix = '';
        }
        append('text', index, chunk);
      });
      const switchTo = (kind: typeof channel) => {
        if (channel === kind) return;
        if (channel === 'text' && !blocked) visible.flush();
        channel = kind;
        if (kind) index = nextIndex++;
      };
      return {
        onDelta(text: string) {
          if (blocked) return;
          switchTo('text');
          try { visible.write(text); }
          catch (error) {
            if ((error as { code?: string }).code !== 'unexpected_tool_markup') throw error;
            blocked = true;
          }
        },
        onReasoningDelta(text: string) { switchTo('thinking'); append('thinking', index, text); },
        onToolCallDelta(call: AiChatToolCall) {
          let position = positions.get(call);
          if (position === undefined) {
            switchTo(undefined);
            position = nextIndex++;
            positions.set(call, position);
          }
          const previous = parts.get(position);
          if (previous?.kind !== 'tool' || previous.name !== call.function.name) tool(call, {});
        },
        finish() { switchTo(undefined); },
      };
    },
    tool,
    snapshot(answer: string, normalize: (text: string) => string = (text) => text) {
      const finalParts = [...parts.values()].filter((part) => part.kind === 'text' && part.index >= roundStart);
      if (finalParts.length < 2) {
        const index = finalParts[0]?.index ?? nextIndex;
        parts.set(index, { kind: 'text', index, text: answer });
      } else {
        for (const part of finalParts) {
          if (part.kind === 'text') parts.set(part.index, { ...part, text: normalize(part.text) });
        }
      }
      return [...parts.values()].sort((left, right) => left.index - right.index);
    },
  };
}
