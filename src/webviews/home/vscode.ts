import type { HomeToExtMessage } from '../../types/messages';
declare function acquireVsCodeApi(): { postMessage(message: HomeToExtMessage): void };
const api = acquireVsCodeApi();
export const send = (message: HomeToExtMessage) => api.postMessage(message);
export const openPdf = (filePath: string) => send({ type: 'home-open-pdf', filePath });
export const external = (url: string) => send({ type: 'home-open-external-url', url });
