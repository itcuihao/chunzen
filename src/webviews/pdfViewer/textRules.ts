// Pure text rules for the PDF text layer (no DOM / pdf.js dependency, unit-tested in tests/textRules.test.ts)

const CIRCLED_NUM_MAP: Record<string, string> = {
  '①': '(1)', '②': '(2)', '③': '(3)', '④': '(4)', '⑤': '(5)',
  '⑥': '(6)', '⑦': '(7)', '⑧': '(8)', '⑨': '(9)', '⑩': '(10)',
  '⑪': '(11)', '⑫': '(12)', '⑬': '(13)', '⑭': '(14)', '⑮': '(15)',
  '⑯': '(16)', '⑰': '(17)', '⑱': '(18)', '⑲': '(19)', '⑳': '(20)',
  '⑴': '(1)', '⑵': '(2)', '⑶': '(3)', '⑷': '(4)', '⑸': '(5)',
  '⑹': '(6)', '⑺': '(7)', '⑻': '(8)', '⑼': '(9)', '⑽': '(10)',
  '⑾': '(11)', '⑿': '(12)', '⒀': '(13)', '⒁': '(14)', '⒂': '(15)',
  '⒃': '(16)', '⒄': '(17)', '⒅': '(18)', '⒆': '(19)', '⒇': '(20)',
  '⒈': '1.', '⒉': '2.', '⒊': '3.', '⒋': '4.', '⒌': '5.',
  '⒍': '6.', '⒎': '7.', '⒏': '8.', '⒐': '9.', '⒑': '10.',
  '⒒': '11.', '⒓': '12.', '⒔': '13.', '⒕': '14.', '⒖': '15.',
  '⒗': '16.', '⒘': '17.', '⒙': '18.', '⒚': '19.', '⒛': '20.',
  '❶': '(1)', '❷': '(2)', '❸': '(3)', '❹': '(4)', '❺': '(5)',
  '❻': '(6)', '❼': '(7)', '❽': '(8)', '❾': '(9)', '❿': '(10)',
  '➀': '(1)', '➁': '(2)', '➂': '(3)', '➃': '(4)', '➄': '(5)',
  '➅': '(6)', '➆': '(7)', '➇': '(8)', '➈': '(9)', '➉': '(10)',
  '➊': '(1)', '➋': '(2)', '➌': '(3)', '➍': '(4)', '➎': '(5)',
  '➏': '(6)', '➐': '(7)', '➑': '(8)', '➒': '(9)', '➓': '(10)',
  '⓵': '(1)', '⓶': '(2)', '⓷': '(3)', '⓸': '(4)', '⓹': '(5)',
  '⓺': '(6)', '⓻': '(7)', '⓼': '(8)', '⓽': '(9)', '⓾': '(10)',
  '㉑': '(21)', '㉒': '(22)', '㉓': '(23)', '㉔': '(24)', '㉕': '(25)',
  '㉖': '(26)', '㉗': '(27)', '㉘': '(28)', '㉙': '(29)', '㉚': '(30)',
  '㉛': '(31)', '㉜': '(32)', '㉝': '(33)', '㉞': '(34)', '㉟': '(35)',
  '㊱': '(36)', '㊲': '(37)', '㊳': '(38)', '㊴': '(39)', '㊵': '(40)',
};

const ROMAN_NUM_MAP: Record<string, string> = {
  'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V',
  'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X',
  'Ⅺ': 'XI', 'Ⅻ': 'XII', 'Ⅼ': 'L', 'Ⅽ': 'C', 'Ⅾ': 'D', 'Ⅿ': 'M',
  'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v',
  'ⅵ': 'vi', 'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x',
  'ⅺ': 'xi', 'ⅻ': 'xii', 'ⅼ': 'l', 'ⅽ': 'c', 'ⅾ': 'd', 'ⅿ': 'm',
};

const BULLET_MAP: Record<string, string> = {
  '\uf0b7': '•',
  '\uf02d': '•',
  '\u2219': '•',
  '\u25cf': '•',
  '\u25e6': '•',
  '\u25aa': '•',
  '\u25a0': '•',
  '\u25cb': '•',
  '\u25a1': '•',
  '\u25c6': '•',
  '\u25c7': '•',
  '\u27a4': '•',
  '\u2023': '•',
  '\u2043': '•',
};

const CIRCLED_NUM_REGEX = new RegExp('[' + Object.keys(CIRCLED_NUM_MAP).join('') + ']', 'g');
const BULLET_REGEX = new RegExp('[' + Object.keys(BULLET_MAP).join('') + ']', 'g');

export function normalizeText(str: string): string {
  if (!str) return '';
  str = str.replace(/[\uFF10-\uFF19]/g, (m) => String.fromCharCode(m.charCodeAt(0) - 0xFEE0));
  str = str.replace(/[\u2160-\u217F]/g, (m) => ROMAN_NUM_MAP[m] || m);
  str = str.replace(CIRCLED_NUM_REGEX, (m) => CIRCLED_NUM_MAP[m] || m);
  // Normalize circled/parenthesized letters:
  // Circled Capital Letters U+24B6 - U+24CF (Ⓐ - Ⓩ) -> (A) - (Z)
  str = str.replace(/[\u24B6-\u24CF]/g, (m) => `(${String.fromCharCode(m.charCodeAt(0) - 0x24B6 + 65)})`);
  // Circled Small Letters U+24D0 - U+24E9 (ⓐ - ⓩ) -> (a) - (z)
  str = str.replace(/[\u24D0-\u24E9]/g, (m) => `(${String.fromCharCode(m.charCodeAt(0) - 0x24D0 + 97)})`);
  // Parenthesized Small Letters U+249C - U+24B5 (⒜ - ⒵) -> (a) - (z)
  str = str.replace(/[\u249C-\u24B5]/g, (m) => `(${String.fromCharCode(m.charCodeAt(0) - 0x249C + 97)})`);
  str = str.replace(BULLET_REGEX, (m) => BULLET_MAP[m] || m);
  // Strip unmapped Private Use Area icon glyphs (e.g. ORCID U+E840 rendering as □)
  // and stray ASCII control chars (e.g. LaTeX \binom delimiter glyphs \u0000/\u0001).
  // eslint-disable-next-line no-control-regex
  str = str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uE000-\uF8FF]/g, '');
  str = str.replace(/^(\s*)[·⋅](\s+)/, '$1•$2');
  return str;
}

function isStandaloneListOrRefNumber(trimmed: string): boolean {
  const m = trimmed.match(/^(?:\[(\d{1,4})\]\.?|\((\d{1,4})\)\.?|(\d{1,4})\.)$/);
  if (!m) return false;
  const num = parseInt(m[1] || m[2] || m[3], 10);
  // 排除 1800~2100 独立年份，避免把句尾年份误并入下一句
  if (num >= 1800 && num <= 2100) return false;
  return true;
}

export function splitIntoSentences(text: string): string[] {
  const DOT_PLACEHOLDER = '__DOT_ABBR__';
  const protectedText = text
    // Common academic abbreviations that should not terminate a sentence.
    .replace(/\bet\s+al\./gi, (m) => m.replaceAll('.', DOT_PLACEHOLDER))
    .replace(/\b(e\.g|i\.e|fig|figs|eq|eqs|ref|refs|no|nos|dr|mr|mrs|ms|prof|inc|vs)\./gi, (m) => m.replaceAll('.', DOT_PLACEHOLDER))
    // Single-letter initials (e.g. "S.-S. Wang", "A. B. Smith", "Bo O. Zhou"),
    // avoiding sentence-ending panel/group letters after lowercase words (e.g. "view of E. Scale bar").
    .replace(/\b([A-Z])\./g, (m, letter: string, offset: number, str: string) => {
      const before = str.slice(0, offset);
      const after = str.slice(offset + m.length);
      if (/^(?:-|\s+[A-Z]\.)/.test(after)) return `${letter}${DOT_PLACEHOLDER}`;
      if (/\b[a-z]+\s+$/.test(before)) return m;
      return `${letter}${DOT_PLACEHOLDER}`;
    });

  const results: string[] = [];
  // 英文句末标点需后跟空白/结尾（或紧跟右括号/右方括号后的大写句首，如 "(Figure 2c).Although"、"[33,34].In"），
  // 避免切开 3.14、e.g.、URL；中文标点后通常无空格，直接断句。
  // 每次匹配均从 last 切片到 re.lastIndex，确保任何被跳过的字符（如小数、URL 内的点）绝不丢失。
  const re = /(?:[.!?]+["'”’»」』）】)\]]*(?=\s|$)|(?<=[)\]])[.!?]+(?=[A-Z])|[。！？]+["'”’»」』）】)\]]*)\s*/g;
  let last = 0;
  while (re.exec(protectedText)) {
    results.push(protectedText.slice(last, re.lastIndex));
    last = re.lastIndex;
  }
  if (last < protectedText.length) results.push(protectedText.slice(last));

  const restored = results.map(s => s.replaceAll(DOT_PLACEHOLDER, '.'));

  // 合并过短的非空碎片（<= 2 个非空字符，如 "1."）以及 1~4 位列表/参考文献编号碎片
  // （如 "10."、"999."、"[10]"、"(10)"）到相邻句，确保不丢弃任何真实字符；
  // 仅当整串本身 <= 2 个非空字符（如 "a"）时才返回空数组。
  const merged: string[] = [];
  for (let i = 0; i < restored.length; i++) {
    const seg = restored[i];
    const trimmed = seg.trim();
    if (trimmed.length === 0) {
      if (merged.length > 0) {
        merged[merged.length - 1] += seg;
      } else if (i + 1 < restored.length) {
        restored[i + 1] = seg + restored[i + 1];
      }
      continue;
    }
    if (trimmed.length <= 2 || isStandaloneListOrRefNumber(trimmed)) {
      if (i + 1 < restored.length) {
        restored[i + 1] = seg + restored[i + 1];
      } else if (merged.length > 0) {
        merged[merged.length - 1] += seg;
      } else {
        merged.push(seg);
      }
      continue;
    }
    merged.push(seg);
  }

  return merged.filter(s => s.trim().length > 2);
}

const COMPOUND_HYPHEN_PREFIXES = new Set([
  'pro', 'anti', 'non', 'pre', 'post', 'co', 're', 'self', 'cross',
  'over', 'under', 'multi', 'semi', 'sub', 'inter', 'intra',
  'micro', 'macro', 'mono', 'bi', 'de',
  'well', 'high', 'low', 'long', 'short', 'half', 'up', 'down',
  'single', 'double', 'two', 'three',
]);

// Ambiguous prefixes that can also appear as the first syllable of ordinary
// single English words when hyphenated at line-end (e.g. "Inter-estingly",
// "pro-tein", "re-sults", "de-scribe", "over-came").
const AMBIGUOUS_SYLLABLE_PREFIXES = new Set([
  'pro', 'pre', 'post', 'co', 're', 'de', 'sub', 'inter', 'over', 'under', 'bi', 'up', 'down',
]);

// Common closed-word stems or broken syllable fragments following ambiguous prefixes.
const BROKEN_STEM_OR_CLOSED_SUFFIX = new Set([
  'all', 'came', 'come', 'view', 'look', 'see', 'take', 'turn', 'lap', 'on', 'per', 'load', 'date',
  'search', 'sult', 'sults', 'port', 'ports', 'ported', 'quire', 'quires', 'quired',
  'duce', 'duced', 'duces', 'duction', 'ductions',
  'main', 'mains', 'mained', 'gulate', 'gulates', 'gulated', 'gulation',
  'scribe', 'scribes', 'scribed', 'scription', 'termine', 'termined', 'tect', 'tects', 'tected', 'tection',
  'velop', 'veloped', 'velopment', 'pend', 'pends', 'pended', 'rive', 'rived', 'monstrate', 'monstrated',
  'sent', 'sents', 'sented', 'vious', 'viously', 'dict', 'dicts', 'dicted', 'pare', 'pared',
  'tein', 'teins', 'mote', 'motes', 'moted', 'moting', 'pose', 'poses', 'posed', 'posing',
  'cess', 'cesses', 'cessed', 'cessing', 'vide', 'vides', 'vided',
  'gress', 'gresses', 'gressed', 'gression', 'ject', 'jects', 'jected', 'spect',
  'ntrol', 'ntain', 'mplex', 'mplete', 'nsider', 'ntribute', 'nclusion',
  'stantial', 'sequent', 'stance', 'est', 'ests', 'ested', 'esting', 'estingly', 'action', 'actions', 'nal',
  'ological', 'ology', 'nding', 'nds',
]);

/**
 * Decide whether a line-end hyphen between `left` (ending with `-`) and `right`
 * should be preserved (e.g. "pro-" + "proliferation" -> "pro-proliferation")
 * rather than deleted as a line-wrap hyphen ("experi-" + "ments" -> "experiments").
 */
export function shouldPreserveHyphen(left: string, right: string): boolean {
  const plainLeft = left.replace(/<[^>]+>/g, '').trimEnd();
  const plainRight = right.replace(/<[^>]+>/g, '').trimStart();
  if (!plainLeft.endsWith('-') || !plainRight) return false;

  const rightWordMatch = plainRight.match(/^([a-zA-Z0-9]+)/);
  if (!rightWordMatch) return false;
  const rightWord = rightWordMatch[1];

  // Preserve numeric ranges like "141-157".
  if (/\d-$/.test(plainLeft) && /^\d/.test(rightWord)) {
    return true;
  }

  // Only match prefix as a full word boundary (not "dispro-" or "circRNA-pro-").
  const leftMatch = plainLeft.match(/(?:^|[\s([{"'“‘>])([a-zA-Z]+)-$/);
  if (!leftMatch) return false;

  const prefix = leftMatch[1].toLowerCase();
  if (!COMPOUND_HYPHEN_PREFIXES.has(prefix)) return false;

  const rightLower = rightWord.toLowerCase();
  if (rightLower.length < 3) return false;

  if (AMBIGUOUS_SYLLABLE_PREFIXES.has(prefix)) {
    if (BROKEN_STEM_OR_CLOSED_SUFFIX.has(rightLower)) return false;
    if (!/[aeiouy]/.test(rightLower)) return false;
    if (/^([bcdfghjklmnpqrstvwxz])\1|^(?:nt|nd|ng|nk|mp|mb|lp|lt|ld|lk|rk|rt|rd|rm|rn|rp|rs|ct|pt|ft|xt)/.test(rightLower)) {
      return false;
    }
  }

  return true;
}

const ORDINARY_PUNCT_RE = /^[\s.,;:!?'"“”‘’()[\]{}—–\-…·•/]+$/;

export function isMathArtifact(str: string): boolean {
  // LaTeX commands
  if (/^\\[a-zA-Z]+/.test(str)) return true;

  // Never discard ordinary prose punctuation combinations (e.g. ").", "],", "—", "...")
  if (ORDINARY_PUNCT_RE.test(str)) return false;

  // Pure math symbols (single char) — keep prose statistical/scientific operators (±, ≤, ≥, ×)
  if (str.length === 1 && /[∫∑∏∞∂√∇→←↑↓↔⇒⇐⇔ℕℝℂℤ]/.test(str)) return true;

  // Filter only if it has no alphanumeric/CJK characters and length > 1 (e.g. math operators like "+-", "<=")
  if (str.length > 1 && !/[a-zA-Z0-9\u4e00-\u9fff]/.test(str)) return true;

  return false;
}

const FORMULA_KEYWORDS = new Set([
  'loss', 'objective', 'log', 'exp', 'sin', 'cos', 'tan', 'max', 'min', 'arg', 'argmax', 'argmin',
  'softmax', 'sigmoid', 'norm', 'mean', 'var', 'std', 'cov', 'det', 'diag', 'trace', 'rank',
  'prob', 'true', 'false', 'pretrain', 'train', 'test', 'eval', 'model', 'data', 'where',
  'subject', 'such', 'that', 'with', 'for', 'all', 'and', 'then', 'else', 'sum', 'prod',
  'clip', 'relu', 'gelu', 'tanh', 'lim', 'inf', 'sup', 'sgn', 'mod', 'div', 'grad',
  'fpr', 'fnr', 'tpr', 'tnr', 'fdr', 'auc', 'roc', 'mse', 'mae', 'rmse', 'kl', 'ce',
]);

/**
 * Identify standalone display equations / formula blocks so they can be
 * preserved verbatim without being sent to translation engines.
 * Conservative on prose: any normal sentence with >= 5 ordinary English words
 * or CJK prose is never classified as a formula.
 */
export function isStandaloneFormula(text: string): boolean {
  const plain = (text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain || plain.length > 320) return false;

  // Never classify figure/table captions, numbered section headings, or CJK prose as formulas.
  if (/^(?:fig(?:ure)?\.?|extended\s+data\s+fig(?:ure)?\.?|supplementary\s+fig(?:ure)?\.?|table|图|表)\s*[sS]?\d+/i.test(plain)) {
    return false;
  }
  if (/^\d+(?:\.\d+)*\s+[A-Z][a-z]+/.test(plain)) return false;
  if (/[\u4e00-\u9fff]{2,}/.test(plain)) return false;

  // Standalone equation number tag, e.g. "(1)", "(2.3)"
  if (/^\(\d+(?:\.\d+)?\)$/.test(plain)) return true;

  const words = plain.match(/[a-zA-Z]{4,}/g) || [];
  let proseWords = 0;
  for (const w of words) {
    if (FORMULA_KEYWORDS.has(w.toLowerCase())) continue;
    if (/^[A-Z]{4}$/.test(w)) continue;
    proseWords++;
  }
  if (proseWords >= 5) return false;

  const hasRelation = /[=≈≠≤≥∼∈∉⊂⊃⊆⊇→←⇒⇐⇔∝≡]/.test(plain);
  const hasArith = /[+\-−×÷±/|]/.test(plain);
  const hasGreekOrMath = /[α-ωΑ-ΩθφϕβγσπλμϵεδεηκνξρτψωΓΔΘΛΞΠΣΦΨΩ∑∫∏∂∇∞∀∃∅]/.test(plain);
  const scriptCount = ((text || '').match(/<(?:sub|sup)>/gi) || []).length;

  if ((hasRelation || hasGreekOrMath) && (hasRelation || scriptCount >= 2 || hasArith)) {
    return true;
  }
  if (scriptCount >= 3 && proseWords <= 2 && plain.length <= 160) {
    return true;
  }
  return false;
}

export type ReflowFidelityReason = 'garbled' | 'unbalanced-brackets';

export interface ReflowFidelityReport {
  hasIssues: boolean;
  reasons: ReflowFidelityReason[];
  affectedCount: number;
}

/**
 * Lightweight fidelity audit for reflowed text paragraphs.
 * Flags genuine PDF extraction anomalies (garbled ToUnicode glyphs or unmatched brackets)
 * without producing false positives on normal cross-page continuation paragraphs.
 */
export function detectReflowFidelityIssues(
  paragraphs: ReadonlyArray<{ text?: string; imageDataUrl?: string; skipped?: boolean; blockType?: string }>
): ReflowFidelityReport {
  const reasons = new Set<ReflowFidelityReason>();
  let affectedCount = 0;

  const textParas = paragraphs.filter(
    (p) => !p.skipped && !p.imageDataUrl && p.blockType !== 'table' && (p.text || '').trim().length > 0
  );

  for (let i = 0; i < textParas.length; i++) {
    const clean = (textParas[i].text || '').replace(/<\/?(?:i|b|sup|sub)>/gi, '').trim();
    if (!clean) continue;

    let flagged = false;
    // 1. Missing ToUnicode CMap / garbled glyphs (replacement char or >=2 PUA chars)
    const puaCount = (clean.match(/[\uE000-\uF8FF]/g) || []).length;
    if (clean.includes('\uFFFD') || puaCount >= 2) {
      reasons.add('garbled');
      flagged = true;
    }

    // 2. Unbalanced parentheses/brackets inside complete non-boundary paragraphs
    const isBoundary = i === 0 || i === textParas.length - 1;
    if (!isBoundary && clean.length >= 24) {
      const openParen = (clean.match(/\(/g) || []).length;
      const closeParen = (clean.match(/\)/g) || []).length;
      const openSq = (clean.match(/\[/g) || []).length;
      const closeSq = (clean.match(/\]/g) || []).length;
      // Ignore simple list markers like "1)" or "a)" when openParen === 0 && closeParen === 1
      const isSimpleListMarker = openParen === 0 && closeParen === 1 && /^\s*[a-z0-9]{1,2}\)/i.test(clean);
      if ((openParen !== closeParen && !isSimpleListMarker) || openSq !== closeSq) {
        reasons.add('unbalanced-brackets');
        flagged = true;
      }
    }

    if (flagged) affectedCount++;
  }

  return {
    hasIssues: reasons.size > 0,
    reasons: [...reasons],
    affectedCount
  };
}

/**
 * Return the reference-number marker when a line/paragraph contains ONLY a
 * standalone hanging-indent number such as "23.", "[23]", "(23)" or "23".
 * Returns undefined for ordinary prose or numbers with trailing text.
 */
export function extractStandaloneReferenceNumber(str: string): string | undefined {
  const text = (str || '').replace(/<[^>]+>/g, '').trim();
  if (!text) return undefined;
  const explicit = text.match(/^(\[(\d{1,4})\]|\((\d{1,4})\)|(\d{1,4})\.)$/);
  if (explicit) {
    const num = parseInt(explicit[2] || explicit[3] || explicit[4], 10);
    // Never treat a standalone year (e.g. "2023.") as a reference index.
    if (num >= 1800 && num <= 2100) return undefined;
    return explicit[1];
  }
  const naked = text.match(/^(\d{1,3})$/);
  if (naked) return naked[1];
  return undefined;
}

export function isReferenceStart(str: string, inReferencesSection: boolean = false, isHanging?: boolean): boolean {
  const text = str.replace(/<[^>]+>/g, '').trim();
  if (/^\[\d{1,4}\]/.test(text)) return true;
  if (/^\[\d{1,4}[,;]/.test(text)) return true;
  
  const dotNumMatch = text.match(/^(\d{1,4})\.\s/);
  if (dotNumMatch) {
    const num = parseInt(dotNumMatch[1], 10);
    const isYear = num >= 1800 && num <= 2100;
    if (!isYear) {
      if (inReferencesSection || text.length > 10) return true;
    }
  }

  // Standalone dot-numbers like "17." (which may be a separate segment)
  const standaloneDotNumMatch = text.match(/^(\d{1,4})\.$/);
  if (standaloneDotNumMatch) {
    const num = parseInt(standaloneDotNumMatch[1], 10);
    const isYear = num >= 1800 && num <= 2100;
    if (!isYear) return true;
  }

  // Standalone bracketed numbers like "[17]"
  if (/^\[\d{1,4}\]$/.test(text)) return true;
  
  // Naked numbers in references section
  if (inReferencesSection) {
    const nakedMatch = text.match(/^(\d{1,4})(?:\s+(.*))?$/);
    if (nakedMatch) {
      const num = parseInt(nakedMatch[1], 10);
      const isYear = num >= 1800 && num <= 2100;
      if (!isYear) return true;
    }
  }

  // Author-date style check
  const hasAuthorPattern = /^[A-Z][a-zA-Z\u00C0-\u017F-]+,?\s+[A-Z]\b/.test(text);
  if (hasAuthorPattern) {
    if (inReferencesSection) {
      if (isHanging === true) {
        return true;
      } else if (isHanging === false) {
        return false;
      } else {
        return /\b(19|20)\d{2}\b/.test(text);
      }
    } else {
      return /\b(19|20)\d{2}\b/.test(text);
    }
  }

  return false;
}

export interface ParagraphMetrics {
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
}

/** 段落外接框与平均字号（纯计算，items 坐标已是视口像素） */
export function computeParagraphMetrics(
  items: Array<{ x: number; y: number; width: number; height: number }>
): ParagraphMetrics {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, heightSum = 0;
  for (const it of items) {
    minX = Math.min(minX, it.x);
    minY = Math.min(minY, it.y);
    maxX = Math.max(maxX, it.x + it.width);
    maxY = Math.max(maxY, it.y + it.height);
    heightSum += it.height;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    fontSize: heightSum / items.length
  };
}
