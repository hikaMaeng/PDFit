import type { ComponentProps } from 'react';
import { Bot2Assistant, type Bot2Frame } from '@pdfit/bot2/front';

/** Bot2 stays independent of the reader package; the app hands it the standard popup frame. */
export function createBotAssistant(Frame: Bot2Frame) {
  return function BotAssistant(props: Omit<ComponentProps<typeof Bot2Assistant>, 'Frame'>) {
    return <Bot2Assistant {...props} Frame={Frame} />;
  };
}
