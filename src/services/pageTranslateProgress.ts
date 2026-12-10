// 整页流式翻译的纯逻辑：进度推进与熔断判定。
// 不依赖 vscode，供 PdfEditorProvider 使用并被 node:test 覆盖。

export interface PageTranslateProgress {
  pageNumber: number;
  /** 已处理段落数（含失败） */
  current: number;
  total: number;
  /** 失败段落数 */
  failed: number;
  /** 首个失败原因；undefined 表示尚无失败 */
  firstError?: string;
  /** 连续失败计数，用于熔断（如密钥无效时避免整页逐条撞墙） */
  consecutiveFailures: number;
}

export function startProgress(pageNumber: number, total: number): PageTranslateProgress {
  return { pageNumber, current: 0, total, failed: 0, consecutiveFailures: 0 };
}

/** 每完成一段（成功或失败）调用一次，返回新的进度对象（不修改入参） */
export function advanceProgress(
  progress: PageTranslateProgress,
  outcome: { ok: true } | { ok: false; error: string }
): PageTranslateProgress {
  if (outcome.ok) {
    return { ...progress, current: progress.current + 1, consecutiveFailures: 0 };
  }
  return {
    ...progress,
    current: progress.current + 1,
    failed: progress.failed + 1,
    firstError: progress.firstError ?? outcome.error,
    consecutiveFailures: progress.consecutiveFailures + 1
  };
}

/** 连续失败达到阈值即熔断，剩余段落不再请求 */
export function shouldAbort(progress: PageTranslateProgress, maxConsecutiveFailures: number): boolean {
  return progress.consecutiveFailures >= maxConsecutiveFailures;
}

/** 全部结束后生成用户可见的失败提示；无失败返回 undefined */
export function summarizeFailure(progress: PageTranslateProgress): string | undefined {
  if (!progress.firstError) return undefined;
  return `整页翻译有 ${progress.failed}/${progress.total} 段失败（其余段落已显示译文）：${progress.firstError}`;
}