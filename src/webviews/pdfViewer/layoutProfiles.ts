// Pure module: journal layout profile definitions & auto-detection (no vscode / React / DOM dependency)

export type ResolvedLayoutProfileId =
  | 'biomed-2col'
  | 'cs-2col'
  | 'preprint-1col'
  | 'dense-compact';

export type LayoutProfileId = 'auto' | ResolvedLayoutProfileId;

export interface LayoutProfileParams {
  id: ResolvedLayoutProfileId;
  /** Column layout strategy: auto-detect, force single-column, or prefer double-column */
  columnMode: 'auto' | 'single' | 'double';
  /** Minimum first-line indent relative to line height to start a new body paragraph */
  firstLineIndentRatio: number;
  /** Minimum absolute first-line indent in px (at 1x scale) */
  firstLineIndentMinPx: number;
  /** Whether a first-line indent also requires extra vertical spacing between paragraphs */
  firstLineIndentRequireSpacing: boolean;
  /** Enable sidebar TOC/metadata column detection (useful for Elsevier/Reviews layouts) */
  enableSidebarDetection: boolean;
  /** Outer bottom margin fraction where trailing page-number footers are stripped */
  footerOuterMarginRatio: number;
  /** Extra guards against italic gene names / in-text citations being misread as headings */
  strictHeadingGuard: boolean;
  /** Prefer author-year citation parsing hints for biology/medical journals */
  preferAuthorYear: boolean;
}

export const LAYOUT_PROFILE_IDS: readonly LayoutProfileId[] = [
  'auto',
  'biomed-2col',
  'cs-2col',
  'preprint-1col',
  'dense-compact',
] as const;

export const LAYOUT_PROFILES: Record<ResolvedLayoutProfileId, LayoutProfileParams> = {
  'biomed-2col': {
    id: 'biomed-2col',
    columnMode: 'auto',
    firstLineIndentRatio: 0.85,
    firstLineIndentMinPx: 8,
    firstLineIndentRequireSpacing: false,
    enableSidebarDetection: false,
    footerOuterMarginRatio: 0.055,
    strictHeadingGuard: true,
    preferAuthorYear: true,
  },
  'cs-2col': {
    id: 'cs-2col',
    columnMode: 'auto',
    firstLineIndentRatio: 1.1,
    firstLineIndentMinPx: 10,
    firstLineIndentRequireSpacing: false,
    enableSidebarDetection: false,
    footerOuterMarginRatio: 0.06,
    strictHeadingGuard: false,
    preferAuthorYear: false,
  },
  'preprint-1col': {
    id: 'preprint-1col',
    columnMode: 'single',
    firstLineIndentRatio: 1.2,
    firstLineIndentMinPx: 10,
    firstLineIndentRequireSpacing: true,
    enableSidebarDetection: false,
    footerOuterMarginRatio: 0.06,
    strictHeadingGuard: false,
    preferAuthorYear: false,
  },
  'dense-compact': {
    id: 'dense-compact',
    columnMode: 'auto',
    firstLineIndentRatio: 1.2,
    firstLineIndentMinPx: 10,
    firstLineIndentRequireSpacing: true,
    enableSidebarDetection: true,
    footerOuterMarginRatio: 0.08,
    strictHeadingGuard: false,
    preferAuthorYear: false,
  },
};

export function normalizeLayoutProfileId(value: unknown): LayoutProfileId {
  if (
    value === 'auto' ||
    value === 'biomed-2col' ||
    value === 'cs-2col' ||
    value === 'preprint-1col' ||
    value === 'dense-compact'
  ) {
    return value;
  }
  return 'auto';
}

export function getLayoutProfileParams(id: ResolvedLayoutProfileId): LayoutProfileParams {
  return LAYOUT_PROFILES[id];
}

export interface LayoutProfileDetectInput {
  doi?: string;
  firstPageText?: string;
  hasSidebarEvidence?: boolean;
  doubleColumnSupport?: number;
}

export interface LayoutProfileDetectResult {
  profile: ResolvedLayoutProfileId;
  reason: 'doi' | 'journal' | 'cjk' | 'geometry' | 'default';
}

const BIOMED_DOI_PREFIXES = [
  '10.1084/', // JEM / JCB / JGP (Rockefeller University Press)
  '10.1038/', // Nature Portfolio
  '10.1126/', // Science
  '10.1073/', // PNAS
  '10.1056/', // NEJM
  '10.1016/j.cell',
  '10.1016/j.stem',
  '10.1016/j.immuni',
  '10.1016/j.molcel',
  '10.1016/j.neuron',
  '10.1016/j.ccell',
  '10.1016/j.celrep',
  '10.1016/s0140-6736', // Lancet
];

const CS_DOI_PREFIXES = [
  '10.1109/', // IEEE
  '10.1145/', // ACM
  '10.18653/', // ACL
];

const DENSE_DOI_PREFIXES = [
  '10.3390/', // MDPI
  '10.3389/', // Frontiers
];

/**
 * Detect the best matching journal layout profile from page 1 metadata & text.
 * Pure, synchronous, zero network cost.
 */
export function detectLayoutProfile(input: LayoutProfileDetectInput): LayoutProfileDetectResult {
  const doi = (input.doi || '').trim().toLowerCase();
  const text = input.firstPageText || '';
  const lower = text.toLowerCase();

  // 1. DOI prefix fingerprint (highest precision)
  if (doi) {
    if (BIOMED_DOI_PREFIXES.some((p) => doi.startsWith(p))) {
      return { profile: 'biomed-2col', reason: 'doi' };
    }
    if (CS_DOI_PREFIXES.some((p) => doi.startsWith(p))) {
      return { profile: 'cs-2col', reason: 'doi' };
    }
    if (DENSE_DOI_PREFIXES.some((p) => doi.startsWith(p))) {
      return { profile: 'dense-compact', reason: 'doi' };
    }
    if (doi.startsWith('10.1016/') && input.hasSidebarEvidence) {
      return { profile: 'dense-compact', reason: 'doi' };
    }
  }

  // 2. Journal / publisher text hints on page 1
  if (
    /\b(?:journal of experimental medicine|rupress\.org|nature medicine|nature communications|nature methods|cell stem cell|cell reports|new england journal of medicine|proceedings of the national academy of sciences|the lancet)\b/i.test(lower)
  ) {
    return { profile: 'biomed-2col', reason: 'journal' };
  }
  if (
    /\b(?:ieee transactions|proceedings of the acm|acm computing surveys|acl anthology|cvpr|neurips|icml|iclr|aaai conference)\b/i.test(lower)
  ) {
    return { profile: 'cs-2col', reason: 'journal' };
  }
  if (
    /\b(?:sciencedirect|current opinion|frontiers in|nature reviews|mdpi)\b/i.test(lower)
  ) {
    return { profile: 'dense-compact', reason: 'journal' };
  }

  // 3. CJK-heavy single-column papers / theses
  const cjkMatches = text.match(/[\u4e00-\u9fff]/g);
  const nonWsLen = text.replace(/\s+/g, '').length;
  if (cjkMatches && nonWsLen > 0 && cjkMatches.length / nonWsLen >= 0.15) {
    return { profile: 'preprint-1col', reason: 'cjk' };
  }

  // 4. Geometry fallback
  if (input.hasSidebarEvidence) {
    return { profile: 'dense-compact', reason: 'geometry' };
  }
  if (typeof input.doubleColumnSupport === 'number' && input.doubleColumnSupport >= 0.3) {
    return { profile: 'biomed-2col', reason: 'geometry' };
  }
  if (doi.startsWith('10.48550/') || doi.startsWith('10.1101/')) {
    return { profile: 'preprint-1col', reason: 'doi' };
  }

  return { profile: 'preprint-1col', reason: 'default' };
}
