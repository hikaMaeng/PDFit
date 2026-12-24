import type { ComponentProps, ComponentType } from 'react';
import { Bot2Assistant, type Bot2Frame } from '@pdfit/bot2/front';

type PlaceBot = (bounds: { width: number; height: number }) => { x: number; y: number; width: number; height: number };
const besideSidePanels: PlaceBot = ({ width, height }) => ({ x: width - 988, y: 72, width: 480, height: Math.min(720, height - 96) });

/** Bot2 stays independent of the reader package; the app hands it the standard popup frame. */
export function createBotAssistant(Frame: ComponentType<ComponentProps<Bot2Frame> & { defaultRect: PlaceBot }>) {
  // Left of the side panels, so a panel the bot opens does not cover the conversation.
  const PlacedFrame = (props: ComponentProps<Bot2Frame>) => <Frame {...props} defaultRect={besideSidePanels} />;
  return function BotAssistant(props: Omit<ComponentProps<typeof Bot2Assistant>, 'Frame'>) {
    return <Bot2Assistant {...props} Frame={PlacedFrame} />;
  };
}
