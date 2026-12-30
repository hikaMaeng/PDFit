import { PopupImage, usePopupRequest } from '@pdfit/pdfit/client/shared';
import { memo, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ComponentProps, type ComponentType } from 'react';
import { PdfitMarkdown } from '@pdfit/pdfit/front/markdown';
import { Bot2Assistant, type Bot2Frame, type Bot2Host } from '@pdfit/bot2/front';
import { LibrarianAssistant, type LibrarianFrame, type LibrarianHost } from '@pdfit/librarian/front';
import { pdfitLanguagePreferenceModel as language } from '@pdfit/pdfit/front/model/languagePreference';

type PlaceBot = (bounds: { width: number; height: number }) => { x: number; y: number; width: number; height: number };
type PlacedFrameProps<P> = ComponentType<P & { defaultRect: PlaceBot }>;
const besideSidePanels: PlaceBot = ({ width, height }) => ({ x: width - 988, y: 72, width: 480, height: Math.min(720, height - 96) });
const atTheRight: PlaceBot = ({ width, height }) => ({ x: width - 544, y: 72, width: 520, height: Math.min(760, height - 96) });

/** Bot2 stays independent of the reader package; the app hands it the standard popup frame. */
export function createBotAssistant(Frame: PlacedFrameProps<ComponentProps<Bot2Frame>>) {
  // Left of the side panels, so a panel the bot opens does not cover the conversation.
  const PlacedFrame = (props: ComponentProps<Bot2Frame>) => <Frame {...props} defaultRect={besideSidePanels} />;
  return memo(function BotAssistant(props: Omit<ComponentProps<typeof Bot2Assistant>, 'Frame' | 'Markdown' | 'Preview' | 'ask'>) {
    useSyncExternalStore(language.subscribe, language.getVersion, language.getVersion);
    const { ask, dialog } = usePopupRequest();
    return <><Bot2Assistant {...props} ask={ask} Preview={PopupImage} Markdown={PdfitMarkdown} Frame={PlacedFrame} />{dialog}</>;
  });
}

/** The library screen has its own bot, the librarian; a reader opened inside the service keeps Bot2. */
export function createServiceAssistant(Frame: PlacedFrameProps<ComponentProps<Bot2Frame>> & PlacedFrameProps<ComponentProps<LibrarianFrame>>) {
  const BotAssistant = createBotAssistant(Frame);
  const LibraryFrame = (props: ComponentProps<LibrarianFrame>) => <Frame {...props} defaultRect={atTheRight} />;
  const Librarian = memo(function Librarian({ host }: { host: LibrarianHost }) {
    useSyncExternalStore(language.subscribe, language.getVersion, language.getVersion);
    return <LibrarianAssistant Preview={PopupImage} host={host} Markdown={PdfitMarkdown} Frame={LibraryFrame} />;
  });
  function LibraryAssistant({ host }: { host: Bot2Host }) {
    // Keep one conversation per mount while navigation replaces the app callbacks.
    const current = useRef(host);
    useLayoutEffect(() => { current.current = host; }, [host]);
    const library = useMemo<LibrarianHost>(() => ({
      async snapshot() {
        const { tabId, surface, location } = await current.current.snapshot();
        if (surface !== 'library') throw new Error('Expected a library context.');
        return { tabId, surface, location };
      },
      execute: (action, args) => current.current.execute(action, args),
    }), []);
    return <Librarian host={library} />;
  }
  return function ServiceAssistant(props: ComponentProps<typeof BotAssistant>) {
    return props.surface === 'library' ? <LibraryAssistant host={props.host} /> : <BotAssistant {...props} />;
  };
}
