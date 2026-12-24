const CONTROL_MARKERS = ['<tool_call>', '</tool_call>', '<function='];

export function assertBookBotAnswerText(text: string): void {
  const lower = text.toLowerCase();
  if (CONTROL_MARKERS.some((marker) => lower.includes(marker))) {
    throw Object.assign(new Error('The model returned tool markup in the book reply.'), { code: 'unexpected_tool_markup' });
  }
}
