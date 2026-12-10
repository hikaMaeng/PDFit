export const settingsKeys = {
  modelConcurrency: 'ocrConcurrency',
  save: 'save',
  requestTimeoutMinutes: 'aiRequestTimeoutMinutes',
  botContextTokens: 'bookBotContextTokens',
  openaiCompatible: 'aiServerOpenAiCompatible',
  lmStudio: 'aiServerLmStudio',
  noDefaultModel: 'noDefaultAiModel',
  legacyDefault: 'legacyAiModelDefault',
  modelError: 'aiModelSettingsError',
  addLlm: 'addLlmCandidate',
  addEmbedding: 'addEmbeddingCandidate',
  dimensions: 'embeddingDimensions',
  indexDimensions: 'embeddingIndexDimensions',
  batchWidth: 'embeddingBatchWidth',
  maxInput: 'embeddingMaxInput',
  mr: 'embeddingMatryoshka',
  revision: 'embeddingDeploymentRevision',
  documentPrefix: 'embeddingDocumentPrefix',
  queryPrefix: 'embeddingQueryPrefix',
  modelNotice: 'embeddingModelNotice',
  invalidEmbedding: 'settings.embedding.invalid.alert',
  activeEmbeddingConflict: 'settings.embedding.active.alert',
  activeLlmConflict: 'settings.llm.active.alert',
  activeMediaConflict: 'settings.media.active.alert',
  serverSaveError: 'settings.server.save.alert',
  ttsVoice: 'settings.speech.voice.label',
  ttsVoiceHelp: 'settings.speech.voice.message',
} as const;

export const defaultModelLabels = {
  llm: 'defaultLlm',
  embedding: 'defaultEmbedding',
  ocr: 'settings.ocr.default.label',
  tts: 'settings.speech.default.label',
  image: 'settings.media.image.default.label',
} as const;

export const mediaModelLabels = {
  ocr: 'settings.ocr.model.label',
  image: 'settings.media.image.label',
  imageEdit: 'settings.media.image.edit',
  video: 'settings.media.video.label',
  tts: 'settings.speech.model.label',
} as const;

export const addMediaModelLabels = {
  ocr: 'settings.ocr.add.button',
  image: 'settings.media.image.add.button',
  imageEdit: 'settings.media.imageEdit.add.button',
  video: 'settings.media.video.add.button',
  tts: 'settings.media.tts.add.button',
} as const;
