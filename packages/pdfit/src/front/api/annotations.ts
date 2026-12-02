import { uiText } from '../i18n/uiText.js';
import type { Annotation, CreateAnnotationRequest, UpdateAnnotationRequest } from '../../common/protocol/annotations/index.js';
import { requestWithMetadataOutbox } from '../cache/metadataOutbox.js';
import { pageRevisionHeaders } from './pageRevision.js';

const collectionPath = (documentId: string) => `/api/annotations?documentId=${encodeURIComponent(documentId)}`;

export async function listAnnotations(documentId: string, signal?: AbortSignal): Promise<Annotation[]> {
  const response = await fetch(collectionPath(documentId), { cache: 'no-cache', signal });
  if (!response.ok) throw new Error(uiText("주석을 불러오지 못했습니다."));
  return response.json() as Promise<Annotation[]>;
}

export async function createAnnotation(annotation: Annotation, revision?: string): Promise<Annotation> {
  const request: CreateAnnotationRequest = { ...annotation, operationId: crypto.randomUUID() };
  const response = await requestWithMetadataOutbox({ operationId: request.operationId, url: '/api/annotations', method: 'POST', headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) }, body: JSON.stringify(request) });
  if (!response.ok) throw new Error(uiText("주석을 저장하지 못했습니다."));
  return response.json() as Promise<Annotation>;
}

export async function updateAnnotation(annotation: Annotation, revision?: string): Promise<Annotation> {
  const request: UpdateAnnotationRequest = { geometry: annotation.geometry, style: annotation.style };
  const response = await requestWithMetadataOutbox({ coalesceKey: `annotation:update:${annotation.id}`, url: `/api/annotations/${encodeURIComponent(annotation.id)}`, method: 'PATCH', headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) }, body: JSON.stringify(request) });
  if (!response.ok) throw new Error(uiText("주석 변경을 저장하지 못했습니다."));
  return response.json() as Promise<Annotation>;
}

export async function deleteAnnotation(id: string, revision?: string): Promise<void> {
  const response = await requestWithMetadataOutbox({ coalesceKey: `annotation:delete:${id}`, url: `/api/annotations/${encodeURIComponent(id)}`, method: 'DELETE', headers: pageRevisionHeaders(revision) });
  if (!response.ok) throw new Error(uiText("주석 삭제를 저장하지 못했습니다."));
}
