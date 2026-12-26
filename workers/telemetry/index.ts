import { validBatch } from '../../src/telemetry/schema';

interface Env {
  EVENTS: {
    writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void;
  };
}

const maxBytes = 16 * 1024;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== '/v1/events') return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return new Response(null, { status: 415 });
    }
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    let body: unknown;
    try {
      // Enforce the byte limit even without a Content-Length header.
      const bytes = new Uint8Array(maxBytes);
      let offset = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > maxBytes) {
          void reader.cancel().catch(() => {});
          return new Response(null, { status: 413 });
        }
        bytes.set(value, offset);
        offset += value.length;
      }
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
    } catch {
      return new Response(null, { status: 400 });
    }
    if (!validBatch(body)) return new Response(null, { status: 400 });
    for (const item of body.events) {
      const prop = 'engine' in item ? item.engine : 'feature' in item ? item.feature :
        'errorType' in item ? item.errorType : '';
      env.EVENTS.writeDataPoint({
        indexes: [item.installId],
        blobs: [item.event, item.extVersion, item.platform, item.appName, item.uiLanguage, prop, item.vscodeVersion],
        doubles: [item.timestamp]
      });
    }
    return new Response(null, { status: 204 });
  }
};
