// 超长段落按句分块的纯逻辑。
// 百度实测超过约 30KB 会静默截断译文（32KB 请求只返回前 225/400 句），
// 因此大段落必须分块请求。块边界只落在句子之间，保护占位符（[[CZ*_n]]）
// 是单个 token，永远不会被从中间切开。
// 不依赖 vscode，node:test 覆盖。

/** 单块最大字节数（UTF-8）。留出充分余量：实测 11KB 完整、32KB 截断。 */
export const MAX_CHUNK_BYTES = 5500;

/** 与 pdfViewer/textRules.ts splitIntoSentences 同规则（含学术缩写保护），
 *  额外保护 [[CZ...]] 占位符内的句点。两侧规则如有演进需同步。 */
export function splitIntoSentencesForChunk(text: string): string[] {
  const DOT_PLACEHOLDER = '__DOT_ABBR__';
  const protectedText = text
    .replace(/\[\[CZ[A-Z]+_\d+\]\]/g, m => m.replaceAll('.', DOT_PLACEHOLDER))
    .replace(/\bet al\./gi, m => m.replace('.', DOT_PLACEHOLDER))
    .replace(/\b(fig|figs|eq|eqs|ref|refs|no|nos|dr|mr|mrs|ms|prof|inc|vs)\./gi, m => m.replace('.', DOT_PLACEHOLDER))
    .replace(/\b([A-Z])\./g, (m, letter: string, offset: number, str: string) => {
      const before = str.slice(0, offset);
      const after = str.slice(offset + m.length);
      if (/^(?:-|\s+[A-Z]\.)/.test(after)) return `${letter}${DOT_PLACEHOLDER}`;
      if (/\b[a-z]+\s+$/.test(before)) return m;
      return `${letter}${DOT_PLACEHOLDER}`;
    });

  const results: string[] = [];
  const re = /[^.!?。！？]*(?:[.!?]+(?:\s|$)|[。！？]+\s*)/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(protectedText)) !== null) {
    results.push(m[0]);
    last = re.lastIndex;
  }
  if (last < protectedText.length) results.push(protectedText.slice(last));
  return results
    .map(s => s.replaceAll(DOT_PLACEHOLDER, '.'))
    .filter(s => s.length > 0);
}

/**
 * 把长文本切成不超过 maxBytes 的块，边界优先落在句末。
 * 返回值拼接后与原文完全一致（不丢字符）。
 * 单句本身超限的极端情况：按字符硬切（仍不拆占位符 token）。
 */
export function chunkTextForTranslate(text: string, maxBytes = MAX_CHUNK_BYTES): string[] {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return [text];

  const sentences = splitIntoSentencesForChunk(text);
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  const flush = () => {
    if (current) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
  };

  for (const sent of sentences) {
    const sentBytes = Buffer.byteLength(sent, 'utf8');
    if (sentBytes > maxBytes) {
      // 单句超限：先冲刷已积累内容，再按 token 硬切该句
      flush();
      chunks.push(...hardSplitByTokens(sent, maxBytes));
      continue;
    }
    if (currentBytes + sentBytes > maxBytes) flush();
    current += sent;
    currentBytes += sentBytes;
  }
  flush();
  return chunks;
}

/** 按字符累积硬切，但占位符 token 作为整体不可拆 */
function hardSplitByTokens(text: string, maxBytes: number): string[] {
  const tokens = text.split(/(\[\[CZ[A-Z]+_\d+\]\])/).filter(t => t.length > 0);
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  for (const token of tokens) {
    const isPlaceholder = /^\[\[CZ[A-Z]+_\d+\]\]$/.test(token);
    if (isPlaceholder) {
      const b = Buffer.byteLength(token, 'utf8');
      if (currentBytes + b > maxBytes && current) {
        chunks.push(current);
        current = '';
        currentBytes = 0;
      }
      current += token;
      currentBytes += b;
      continue;
    }
    for (const ch of token) {
      const b = Buffer.byteLength(ch, 'utf8');
      if (currentBytes + b > maxBytes && current) {
        chunks.push(current);
        current = '';
        currentBytes = 0;
      }
      current += ch;
      currentBytes += b;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}