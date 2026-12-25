import type { ComponentProps, ComponentType } from 'react';
import { Bot2Assistant, type Bot2Frame } from '@pdfit/bot2/front';
import { LibrarianAssistant, type LibrarianFrame } from '@pdfit/librarian/front';

type PlaceBot = (bounds: { width: number; height: number }) => { x: number; y: number; width: number; height: number };
type PlacedFrameProps<P> = ComponentType<P & { defaultRect: PlaceBot }>;
const besideSidePanels: PlaceBot = ({ width, height }) => ({ x: width - 988, y: 72, width: 480, height: Math.min(720, height - 96) });
const atTheRight: PlaceBot = ({ width, height }) => ({ x: width - 544, y: 72, width: 520, height: Math.min(760, height - 96) });

/** Bot2 stays independent of the reader package; the app hands it the standard popup frame. */
export function createBotAssistant(Frame: PlacedFrameProps<ComponentProps<Bot2Frame>>) {
  // Left of the side panels, so a panel the bot opens does not cover the conversation.
  const PlacedFrame = (props: ComponentProps<Bot2Frame>) => <Frame {...props} defaultRect={besideSidePanels} />;
  return function BotAssistant(props: Omit<ComponentProps<typeof Bot2Assistant>, 'Frame'>) {
    return <Bot2Assistant {...props} Frame={PlacedFrame} />;
  };
}

/** The library screen has its own bot, the librarian; a reader opened inside the service keeps Bot2. */
export function createServiceAssistant(Frame: PlacedFrameProps<ComponentProps<Bot2Frame>> & PlacedFrameProps<ComponentProps<LibrarianFrame>>) {
  const BotAssistant = createBotAssistant(Frame);
  const LibraryFrame = (props: ComponentProps<LibrarianFrame>) => <Frame {...props} defaultRect={atTheRight} />;
  return function ServiceAssistant(props: ComponentProps<typeof BotAssistant>) {
    return props.surface === 'library' ? <LibrarianAssistant host={props.host} Frame={LibraryFrame} /> : <BotAssistant {...props} />;
  };
}
