export interface LocalOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

// Include response decoding even when an injected fetch ignores abort.
export async function localRequest<T>(url: string, options: LocalOptions, init: RequestInit, read: (response: Response) => Promise<T>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Timeout'));
        }, options.timeoutMs ?? 4000);
      }),
      (options.fetch ?? fetch)(url, { ...init, redirect: 'error', credentials: 'omit', signal: controller.signal }).then(read)
    ]);
  } finally {
    clearTimeout(timer);
  }
}
