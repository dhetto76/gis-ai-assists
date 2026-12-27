import type { StatusVerb } from './request-row';
import type { AllowedFolders, AutoApprove, ConnectionCheck, DefaultConnection, Health, Pack, Request, UpdateCheck } from './types';
const json = async <T,>(url: string, init?: RequestInit): Promise<T> => { const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } }); const body = await response.json(); if (!response.ok) throw new Error(body.error || body.note || 'Request failed'); return body; };
export const api = {
  requests: () => json<Request[]>('/api/requests'), packs: () => json<Pack[]>('/api/packs'), health: () => json<Health>('/api/health'),
  create: (body: unknown) => json('/api/requests', { method: 'POST', body: JSON.stringify(body) }),
  /** `confirmEnterprise` is the ticked box for an edit to enterprise (.sde) data. */
  approve: (uid: string, aid: string, target: { workspace: string; version: string }, confirmation = '', confirmEnterprise = false) => json(`/api/requests/${uid}/actions/${aid}/approve`, { method: 'POST', body: JSON.stringify({ ...target, confirmation, confirmEnterprise }) }),
  followUp: (uid: string, text: string, screenshots: string[] = [], files: { name: string; original: string }[] = []) => json(`/api/requests/${uid}/messages`, { method: 'POST', body: JSON.stringify({ text, screenshots, files }) }),
  /** Uploads one pasted or attached picture; returns the name to send with the request or follow-up. */
  uploadScreenshot: (dataUrl: string) => json<{ name: string }>('/api/screenshots', { method: 'POST', body: JSON.stringify({ dataUrl }) }),
  /** Uploads one .txt or .csv file; returns the stored name to send with the request or follow-up. */
  uploadAttachment: (name: string, dataUrl: string) => json<{ name: string }>('/api/attachments', { method: 'POST', body: JSON.stringify({ name, dataUrl }) }),
  checkUpdate: () => json<UpdateCheck>('/api/update/check', { method: 'POST', body: '{}' }),
  install: (version: string) => json<{ from: string; to: string }>('/api/update', { method: 'POST', body: JSON.stringify({ version }) }),
  /** Shows a file or folder in Windows Explorer on the machine the app runs on. */
  openPath: (path: string) => json<{ path: string; folder: boolean }>('/api/open-path', { method: 'POST', body: JSON.stringify({ path }) }),
  allowedFolders: () => json<AllowedFolders>('/api/allowed-folders'),
  allowFolder: (path: string, confirmation: string) => json<AllowedFolders>('/api/allowed-folders', { method: 'POST', body: JSON.stringify({ path, confirmation }) }),
  removeFolder: (path: string) => json<AllowedFolders>('/api/allowed-folders/remove', { method: 'POST', body: JSON.stringify({ path }) }),
  defaultConnection: () => json<DefaultConnection>('/api/default-connection'),
  setDefaultConnection: (workspace: string, version: string) => json<DefaultConnection>('/api/default-connection', { method: 'POST', body: JSON.stringify({ workspace, version }) }),
  testConnection: (workspace: string, version: string) => json<ConnectionCheck>('/api/default-connection/test', { method: 'POST', body: JSON.stringify({ workspace, version }) }),
  clearDefaultConnection: () => json<DefaultConnection>('/api/default-connection/clear', { method: 'POST', body: '{}' }),
  autoApprove: () => json<AutoApprove>('/api/auto-approve'),
  setAutoApprove: (enabled: boolean, tools: string[], enterpriseWrites: boolean, scriptWrites: boolean) => json<AutoApprove>('/api/auto-approve', { method: 'POST', body: JSON.stringify({ enabled, tools, enterpriseWrites, scriptWrites }) }),
  /** Close, reopen, archive or restore a request (see server/index.ts). */
  setStatus: (uid: string, verb: StatusVerb, note = '') => json<Request>(`/api/requests/${uid}/${verb}`, { method: 'POST', body: JSON.stringify({ note }) }),
  /** The same change for several requests; those that cannot take it come back in `skipped`. */
  setStatusMany: (uids: string[], verb: StatusVerb, note = '') => json<{ changed: string[]; skipped: { id: string; reason: string }[] }>('/api/requests/status', { method: 'POST', body: JSON.stringify({ uids, verb, note }) }),
  reject: (uid: string, aid: string, reason: string) => json(`/api/requests/${uid}/actions/${aid}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }),
};
