import type { AnnotationTool, AnnotationType } from '../../common/protocol/annotations/index.js';

export function canEditAnnotation(tool: AnnotationTool, type: AnnotationType) {
  return tool === (type === 'ink' ? 'pen' : type);
}

export class ViewerToolModel {
  private tool: AnnotationTool = 'select';
  closeStickerPicker = () => {
    if (this.tool === 'sticker') this.activate('select');
  };
  private version = 0;
  private readonly listeners = new Set<() => void>();

  getTool = () => this.tool;
  isClipPanelOpen = () => this.tool === 'bookmark';
  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  toggleTool(next: AnnotationTool) {
    this.activate(next === this.tool ? 'select' : next);
  }

  closeClipPanel = () => {
    if (this.isClipPanelOpen()) this.activate('select');
  };

  activate(tool: AnnotationTool) {
    if (tool === this.tool) return;
    this.tool = tool;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }
}
