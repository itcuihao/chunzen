/**
 * DOI / arXiv / ISSN / 期刊名提取器
 * 从 PDF 首页文字中识别论文元数据
 */
export class DoiExtractor {
  // DOI 正则：10.xxxx/xxx
  private static DOI_REGEX = /\b(10\.\d{4,9}\/[^\s"<>{}|\\^`[\]]+)/gi;
  // ISSN 正则：XXXX-XXXX
  private static ISSN_REGEX = /\b(\d{4}-\d{3}[\dX])\b/gi;
  // arXiv 新式编号：2301.12345 / 2301.12345v2
  private static ARXIV_NEW_REGEX = /(?:arxiv\s*:\s*|arxiv\.org\/(?:abs|pdf)\/)(\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}(?:v\d+)?)(?:\.pdf)?/i;
  // arXiv 旧式编号：math.GT/0309136, hep-th/9901001
  private static ARXIV_OLD_REGEX = /(?:arxiv\s*:\s*|arxiv\.org\/(?:abs|pdf)\/)([a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)(?:\.pdf)?/i;
  // 正文裸 arXiv ID（带版本或点号，避免误匹配普通年份）
  private static ARXIV_BARE_REGEX = /\b(\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}(?:v\d+)?)\b/;

  /** 规范化 DOI：去前缀（doi: / https://doi.org/ / dx.doi.org）、去空白与末尾标点 */
  static normalizeDoi(input: string | undefined | null): string | undefined {
    if (typeof input !== 'string') return undefined;
    let value = input.trim();
    if (!value) return undefined;
    value = value.replace(/^doi\s*:\s*/i, '');
    value = value.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    value = value.replace(/^doi\.org\//i, '');
    // 解码 %2F 等常见 URL 编码，但不做可能抛错的整串 decode
    try {
      if (/%[0-9a-f]{2}/i.test(value)) value = decodeURIComponent(value);
    } catch {
      // 保留原值
    }
    value = value.replace(/\s+/g, '');
    value = value.replace(/[.,;)\]}>'"”’]+$/g, '');
    value = value.replace(/^[<([{"'“‘]+/, '');
    if (!/^10\.\d{4,9}\/\S+$/i.test(value)) return undefined;
    return value;
  }

  /** 从文本中提取第一个 DOI 并规范化 */
  static extractDoi(text: string): string | undefined {
    if (!text) return undefined;
    this.DOI_REGEX.lastIndex = 0;
    const matches = text.match(this.DOI_REGEX);
    if (!matches) return undefined;
    return this.normalizeDoi(matches[0]);
  }

  /** 从文本中提取 arXiv ID（保留版本后缀如 v2；不包含 "arXiv:" 前缀） */
  static extractArxivId(text: string): string | undefined {
    if (!text) return undefined;
    const newMatch = text.match(this.ARXIV_NEW_REGEX);
    if (newMatch?.[1]) return this.cleanArxivId(newMatch[1]);
    const oldMatch = text.match(this.ARXIV_OLD_REGEX);
    if (oldMatch?.[1]) return this.cleanArxivId(oldMatch[1]);
    const bareMatch = text.match(this.ARXIV_BARE_REGEX);
    if (bareMatch?.[1]) return this.cleanArxivId(bareMatch[1]);
    return undefined;
  }

  private static cleanArxivId(id: string): string {
    return id.trim().replace(/\.pdf$/i, '').replace(/[.,;)\]}>'"”’]+$/g, '');
  }

  static extractIssn(text: string): string[] {
    if (!text) return [];
    const matches = text.match(this.ISSN_REGEX);
    return matches ? [...new Set(matches)] : [];
  }

  /**
   * 从 PDF 首页文字尝试提取期刊名
   * 策略：寻找常见期刊名模式（通常在论文顶部，格式如 "Nature Methods" 等）
   */
  static extractJournalName(text: string): string | undefined {
    if (!text) return undefined;
    // 取前 500 字符，通常期刊名在此范围内
    const head = text.slice(0, 500);

    // 尝试匹配常见期刊名格式
    const patterns = [
      /(?:Journal of|Proceedings of|IEEE|ACM|Nature|Science|Cell|PNAS|PLOS)\s+[\w\s]+/i,
      /(?:^|\n)([A-Z][A-Za-z\s&]+(?:Journal|Review|Letters|Reports|Communications|Transactions|Proceedings))/m,
    ];

    for (const pattern of patterns) {
      const match = head.match(pattern);
      if (match) {
        return match[0].trim().replace(/\s+/g, ' ');
      }
    }

    return undefined;
  }

  /**
   * 综合提取：返回 DOI、arXiv ID、ISSN 列表、可能的期刊名
   */
  static extract(text: string): { doi?: string; arxivId?: string; issns: string[]; journal?: string } {
    return {
      doi: this.extractDoi(text),
      arxivId: this.extractArxivId(text),
      issns: this.extractIssn(text),
      journal: this.extractJournalName(text)
    };
  }
}
