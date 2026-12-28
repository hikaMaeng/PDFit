import type { AnnotationTool, AnnotationType } from '../../common/protocol/annotations/index.js';

export function canEditAnnotation(tool: AnnotationTool, type: AnnotationType) {
  return tool === (type === 'ink' ? 'pen' : type);
}

export class ViewerToolModel {
  private tool: AnnotationTool = 'select';
  private picker = false;
  isStickerPickerOpen = () => this.picker;
  closeStickerPicker = () => {
    if (!this.picker) return;
    this.picker = false;
    this.listeners.forEach(listener => listener());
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
    if (next === 'sticker') {
      this.picker = true;
      if (this.tool === next) this.listeners.forEach(listener => listener());
      else this.activate(next);
      return;
    }
    this.activate(next === this.tool ? 'select' : next);
  }

  closeClipPanel = () => {
    if (this.isClipPanelOpen()) this.activate('select');
  };

  activate(tool: AnnotationTool) {
    if (tool === this.tool) return;
    this.tool = tool;
    if (tool !== 'sticker') this.picker = false;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }
}
