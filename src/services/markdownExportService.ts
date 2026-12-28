import { buildPaperBacklinkUrl, isLocalPdfUri } from './obsidianBacklinkService';
import type { GlossaryEntry, PaperSkim, SelectionHighlight } from '../types/models';
import type { ExportDocMessage } from '../types/messages';

type Annotation = Pick<SelectionHighlight, 'pageNumber' | 'text' | 'color' | 'note'> & { paragraphId?: string };
interface Extras {
  pdfUri?: string;
  includeBacklinks?: boolean;
  backlinkScheme?: string;
  includeMetadataAndSkim?: boolean;
  metadata?: {
    title?: string;
    authors?: readonly string[];
    journal?: string;
    doi?: string;
    year?: string | number;
    pages?: readonly number[];
    targetLanguage?: string;
    exportedAt?: string;
  };
  skim?: PaperSkim;
  highlights?: readonly Annotation[];
  includeGlossary?: boolean;
  matchedGlossary?: readonly Pick<GlossaryEntry, 'source' | 'target'>[];
}

export interface PaperExportInput extends Extras {
  paragraphs: readonly { page: number; original: string; translated?: string; formulaImage?: string }[];
  includeOriginal: boolean;
  includeHighlights?: boolean;
  untranslatedPolicy: ExportDocMessage['untranslatedPolicy'];
  quoteOriginal?: boolean;
}

function backlink(input: Extras, pageNumber: number, paragraphId?: string) {
  const { pdfUri } = input;
  if (!input.includeBacklinks || !pdfUri || !isLocalPdfUri(pdfUri)) return '';
  return ` [↩ 第 ${pageNumber} 页](${buildPaperBacklinkUrl({ pdfUri, pageNumber, paragraphId, scheme: input.backlinkScheme })})`;
}

function annotationsByPage(input: Extras) {
  const records = input.highlights ?? [];
  const groups = new Map<number, string[]>();
  let count = 0;
  for (const record of records) {
    const text = record.text.trim();
    const note = record.note?.trim();
    if (!note && (!text || record.color === 'none')) continue;
    const lines = groups.get(record.pageNumber) ?? [];
    if (text) lines.push(record.color === 'none' ? text : `==${text}==`);
    if (note) lines.push(`> 想法：${note.replace(/\r?\n/g, '\n> ')}`);
    lines[lines.length - 1] += backlink(input, record.pageNumber, record.paragraphId);
    groups.set(record.pageNumber, lines);
    count++;
  }
  return { pages: groups, count };
}

function render(input: Extras, pages: Map<number, string[]>) {
  if (!pages.size) return '';
  const blocks: string[] = [];
  if (input.includeMetadataAndSkim) {
    const fields = Object.entries(input.metadata ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    if (fields.length) blocks.push(['---', ...fields, '---'].join('\n'));
    if (input.skim) {
      const labels = { problem: '研究问题', method: '研究方法', results: '主要结果', limitations: '局限性' };
      blocks.push('## 论文速览');
      for (const key of Object.keys(labels) as (keyof PaperSkim)[]) {
        blocks.push(`**${labels[key]}**：${input.skim[key]}`);
      }
    }
  }
  for (const [page, lines] of [...pages].sort(([a], [b]) => a - b)) {
    blocks.push(`## 第 ${page} 页` + backlink(input, page), lines.join('\n\n'));
  }
  if (input.includeGlossary && input.matchedGlossary?.length) {
    blocks.push('## 学术术语表', input.matchedGlossary.map(term => `- **${term.source}**：${term.target}`).join('\n'));
  }
  return blocks.join('\n\n') + '\n';
}

export function compilePaperMarkdown(input: PaperExportInput) {
  const pages = new Map<number, string[]>();
  let exportedParagraphCount = 0;
  let translatedParagraphCount = 0;
  let totalParagraphCount = 0;
  for (const paragraph of input.paragraphs) {
    if (paragraph.formulaImage !== undefined) {
      const lines = pages.get(paragraph.page) ?? [];
      const png = paragraph.formulaImage;
      lines.push(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(png)
        ? '![公式](' + png + ')' : '（公式见原文第 ' + paragraph.page + ' 页）');
      pages.set(paragraph.page, lines);
      exportedParagraphCount++;
      totalParagraphCount++;
      continue;
    }
    const source = paragraph.original.trim();
    if (!source) continue;
    totalParagraphCount++;
    const translation = paragraph.translated?.trim();
    if (!translation && input.untranslatedPolicy === 'skip') continue;
    const lines = pages.get(paragraph.page) ?? [];
    if (!translation || input.includeOriginal) {
      lines.push(input.quoteOriginal ? '> ' + source.replace(/\n/g, '\n> ') : source);
    }
    if (translation) {
      translatedParagraphCount++;
      const heading = !input.includeOriginal && source.match(/^#{1,6}\s+/);
      lines.push(heading ? heading[0] + translation.replace(/^#{1,6}\s+/, '') : translation);
    }
    pages.set(paragraph.page, lines);
    exportedParagraphCount++;
  }
  if (input.includeHighlights) {
    for (const [page, notes] of annotationsByPage(input).pages) {
      pages.get(page)?.push('### 划线与想法', ...notes);
    }
  }
  return {
    markdown: render(input, pages), exportedParagraphCount, translatedParagraphCount,
    totalParagraphCount, isEmpty: exportedParagraphCount === 0
  };
}

export function compileHighlightsOnlyMarkdown(input: Extras) {
  const { pages, count } = annotationsByPage(input);
  return { markdown: render(input, pages), count, isEmpty: count === 0 };
}

export function toUntitledPath(fileName: string, copy = 1) {
  const path = fileName.startsWith('/') ? fileName : '/' + fileName;
  return copy === 1 ? path : path.slice(0, -3) + ` (${copy}).md`;
}

export function buildExportFileName(rawName: string | undefined, fallbackTitle: string, suffix = '') {
  return buildExportBaseName(rawName, fallbackTitle, suffix) + '.md';
}

export function buildExportBaseName(rawName: string | undefined, fallbackTitle: string, suffix: string) {
  const clean = (value: string) => value.replace(/[<>:"/\\|?*\p{Cc}]+/gu, '_')
    .trim().replace(/[. ]+$/, '').replace(/(?:\.(?:md|pdf))+$/i, '').trim();
  const custom = clean(rawName ?? '');
  const ending = custom ? '' : clean(suffix);
  const base = custom || clean(fallbackTitle) || 'ChunZen';
  const safe = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) ? '_' + base : base;
  const encoder = new TextEncoder();
  let name = Array.from(safe).slice(0, 240).join('');
  while (encoder.encode(name).length > 240) name = Array.from(name).slice(0, -1).join('');
  return name.replace(/[. ]+$/, '') + ending;
}
