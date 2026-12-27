import { FunctionComponent, useEffect, useState } from 'react';
import { useStore } from '../store';
import { useI18n } from '../i18n';
import { Award, AlertTriangle, TrendingUp, BookOpen, ExternalLink, Hash, Compass, Percent, Clock, Building, Send, Calendar, User, UserCheck, Unlock, Lock, Quote, FileText, Layers } from 'lucide-react';
import { PaperTriagePanel } from './PaperTriagePanel';
import { CitationPanel } from './CitationPanel';
import { PaperKeywordsCard } from './PaperKeywordsCard';
import { PaperLinksBar } from './PaperLinksBar';

/** 按本地时区拼 YYYY-MM-DD，避免 toISOString() 在非 UTC 时区产生跨日偏移 */
function formatLocalDate(ts?: number): string {
  const d = typeof ts === 'number' && Number.isFinite(ts) ? new Date(ts) : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const JournalInfoView: FunctionComponent = () => {
  const info = useStore((state) => state.journalInfo);
  const paperKeywords = useStore((state) => state.paperKeywords);
  const citationPaper = useStore((state) => state.citationState?.paper);
  // 期刊布局只跟随独立的界面语言，与翻译目标语言无关
  const { t, resolvedUiLanguage } = useI18n();
  // 英文界面：优先展示国际通用指标（被引数/IF/JCR/出版社/Open Access）
  const isChineseUi = resolvedUiLanguage === 'zh-CN';
  const [coverFailed, setCoverFailed] = useState(false);

  const effectiveDoi = info?.doi || citationPaper?.doi;
  const effectivePmid = info?.pmid || citationPaper?.pmid;
  const effectivePmcId = info?.pmcId || citationPaper?.pmcId;
  const effectiveArxivId = info?.arxivId || citationPaper?.arxivId;
  const effectiveOpenAlexId = info?.openAlexId || citationPaper?.openAlexId;
  const journalEnabled = useStore((state) => state.journalEnabled);
  const effectiveCoverUrl = journalEnabled ? info?.coverUrl : undefined;

  useEffect(() => {
    setCoverFailed(false);
  }, [effectiveCoverUrl]);

  if (!info && !effectiveDoi && paperKeywords.length === 0 && !citationPaper) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center text-secondary-foreground/60 animate-in fade-in duration-200">
        <Compass className="w-10 h-10 mb-3 opacity-40 text-accent/50 animate-spin" style={{ animationDuration: '6s' }} />
        <p className="text-xs italic">{t('journal.empty')}</p>
      </div>
    );
  }

  const displayName = info?.name || citationPaper?.venue || t('journal.paperOnlyTitle');
  const isWarning = Boolean(info?.warning && info.warning !== '正常');
  const todayIso = formatLocalDate();
  const warningSourceName = info?.journalSource === 'letpub' ? 'LetPub' : t('journal.source.ablesci');
  const reportIssueUrl = `https://github.com/itcuihao/chunzen/issues/new?title=${encodeURIComponent(`[数据纠错] ${displayName}`)}`;

  const getCasColorClass = (rank: string) => {
    if (rank.includes('一')) return 'bg-success/10 border-success/30 text-success shadow-[0_0_8px_rgba(72,187,120,0.1)]';
    if (rank.includes('二')) return 'bg-warning/10 border-warning/30 text-warning';
    if (rank.includes('三')) return 'bg-warning/10 border-warning/30 text-warning';
    return 'bg-secondary border-border text-secondary-foreground';
  };

  return (
    <div className="flex flex-col gap-4 animate-in fade-in duration-200">
      {/* Journal Title, Cover & Details Card */}
      {info && (
      <section className={`glass-panel rounded-lg overflow-hidden border p-5 transition-all duration-300 hover:shadow-md ${
        isWarning
          ? 'border-amber-500/40 bg-amber-500/5'
          : 'border-border bg-card/20'
      }`}>
        <div className="flex items-start gap-3.5">
          {effectiveCoverUrl && !coverFailed && (
            <div className="w-[66px] h-[90px] rounded-md overflow-hidden border border-border/80 bg-secondary/30 shadow-sm shrink-0">
              <img
                src={effectiveCoverUrl}
                alt={t('journal.coverAlt', { name: displayName })}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setCoverFailed(true)}
                className="w-full h-full object-cover"
              />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-sans font-bold text-base leading-snug tracking-tight text-foreground select-text break-words">
                {displayName}
              </h3>
              {isWarning && (
                <div className="flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 border border-amber-500/35 text-amber-700 dark:text-amber-300 shrink-0">
                  <AlertTriangle className="w-3 h-3" />
                  {t('journal.warning')}
                </div>
              )}
            </div>
            {(info.issn || info.publisher) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-secondary-foreground/75">
                {info.publisher && <span className="truncate">{info.publisher}</span>}
                {info.issn && <span className="font-mono text-[10px] select-all">ISSN {info.issn}</span>}
              </div>
            )}
          </div>
        </div>

        {isWarning && (
          <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
            <div>
              {t('journal.warningNotice', {
                source: warningSourceName,
                date: todayIso,
                status: info.warning || ''
              })}
            </div>
            <div className="mt-1 opacity-85">{t('journal.warningDisclaimer')}</div>
            <div className="mt-1.5 flex items-center gap-3 text-[10px]">
              {info.url && (
                <a
                  href={info.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline hover:opacity-80"
                >
                  {t('journal.officialNoticeLink')}
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
              <a
                href={reportIssueUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline opacity-80 hover:opacity-100"
              >
                {t('journal.reportIssueLink')}
              </a>
            </div>
          </div>
        )}

        {/* Metrics Grid */}
        <div className="grid grid-cols-2 gap-3 mt-5">
          {info.impactFactor && (
            <div className="flex flex-col p-3 rounded-lg border border-border bg-secondary/30 relative overflow-hidden group hover:border-accent/30 transition-colors">
              <div className="flex items-center gap-1.5 text-secondary-foreground">
                <TrendingUp className="w-3.5 h-3.5 text-accent" />
                <span className="text-[10px] font-medium tracking-wider uppercase">{t('journal.impactFactor')}</span>
              </div>
              <span className="text-xl font-bold text-foreground mt-1 tracking-tight select-text">
                {info.impactFactor}
              </span>
              <div className="absolute right-[-10px] bottom-[-10px] opacity-5 group-hover:opacity-10 transition-opacity">
                <TrendingUp className="w-16 h-16 text-accent" />
              </div>
            </div>
          )}

          {info.citedByCount !== undefined && (
            <div className="flex flex-col p-3 rounded-lg border border-border bg-secondary/30 relative overflow-hidden group hover:border-accent/30 transition-colors">
              <div className="flex items-center gap-1.5 text-secondary-foreground">
                <Quote className="w-3.5 h-3.5 text-accent" />
                <span className="text-[10px] font-medium tracking-wider uppercase">{t('journal.citations')}</span>
              </div>
              <span className="text-xl font-bold text-foreground mt-1 tracking-tight select-text">
                {info.citedByCount.toLocaleString()}
              </span>
              <div className="absolute right-[-10px] bottom-[-10px] opacity-5 group-hover:opacity-10 transition-opacity">
                <Quote className="w-16 h-16 text-accent" />
              </div>
            </div>
          )}

          {info.jcrRanking && (
            <div className="flex flex-col p-3 rounded-lg border border-border bg-secondary/30 relative overflow-hidden group hover:border-accent/30 transition-colors">
              <div className="flex items-center gap-1.5 text-secondary-foreground">
                <Award className="w-3.5 h-3.5 text-[var(--badge-jcr-text)]" />
                <span className="text-[10px] font-medium tracking-wider uppercase">{isChineseUi ? t('journal.jcr') : 'JCR'}</span>
              </div>
              <span className="text-xl font-bold text-[var(--badge-jcr-text)] mt-1 tracking-tight select-text">
                {info.jcrRanking}
              </span>
              <div className="absolute right-[-10px] bottom-[-10px] opacity-5 group-hover:opacity-10 transition-opacity">
                <Award className="w-16 h-16 text-[var(--badge-jcr-text)]" />
              </div>
            </div>
          )}

          {!isChineseUi && info.publisher && (
            <div className="flex flex-col p-3 rounded-lg border border-border bg-secondary/30 relative overflow-hidden group hover:border-accent/30 transition-colors">
              <div className="flex items-center gap-1.5 text-secondary-foreground">
                <Building className="w-3.5 h-3.5 text-accent" />
                <span className="text-[10px] font-medium tracking-wider uppercase">{t('journal.publisher')}</span>
              </div>
              <span className="text-sm font-bold text-foreground mt-1 tracking-tight select-text break-words">
                {info.publisher}
              </span>
            </div>
          )}

          {info.isOpenAccess !== undefined && (
            <div className="flex flex-col p-3 rounded-lg border border-border bg-secondary/30 relative overflow-hidden group hover:border-accent/30 transition-colors">
              <div className="flex items-center gap-1.5 text-secondary-foreground">
                {info.isOpenAccess ? (
                  <Unlock className="w-3.5 h-3.5 text-success" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-secondary-foreground/70" />
                )}
                <span className="text-[10px] font-medium tracking-wider uppercase">{t('journal.openAccess')}</span>
              </div>
              {info.isOpenAccess && info.openAccessUrl && /^https?:\/\//i.test(info.openAccessUrl) ? (
                <a
                  href={info.openAccessUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm font-bold text-success mt-1 tracking-tight inline-flex items-center gap-1 hover:underline select-text"
                >
                  {t('journal.openAccessYes')}
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : (
                <span className={`text-sm font-bold mt-1 tracking-tight select-text ${info.isOpenAccess ? 'text-success' : 'text-secondary-foreground'}`}>
                  {info.isOpenAccess ? t('journal.openAccessYes') : t('journal.openAccessNo')}
                </span>
              )}
            </div>
          )}
        </div>

        {/* CAS Rankings：中文模式下作为主要分区信息展示；非中文模式后置弱化，保持兼容 */}
        {(info.casRanking || info.casSubRanking) && (
          <div className={`flex flex-wrap gap-2 mt-4 pt-3 border-t border-border/30 ${isChineseUi ? '' : 'opacity-70'}`}>
            {info.casRanking && (
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${getCasColorClass(info.casRanking)}`}>
                {t('journal.casMajor', { rank: info.casRanking })}
              </span>
            )}
            {info.casSubRanking && (
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${getCasColorClass(info.casSubRanking)}`}>
                {t('journal.casMinor', { rank: info.casSubRanking })}
              </span>
            )}
          </div>
        )}
        {info.journalSource && (
          <div className="mt-4 pt-2.5 border-t border-border/30 text-[9px] text-secondary-foreground/45 flex items-center justify-between font-sans">
            <span>{t('journal.journalSource')}</span>
            <a 
              href={info.url || (info.journalSource === 'ablesci' ? 'https://www.ablesci.com/journal' : 'https://www.letpub.com.cn')} 
              target="_blank" 
              rel="noreferrer" 
              className="font-bold text-accent hover:underline inline-flex items-center gap-0.5"
            >
              {info.journalSource === 'ablesci' ? t('journal.source.ablesci') : 'LetPub'}
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          </div>
        )}
      </section>
      )}

      {/* Primary DOI + Secondary Third-Party Academic Links */}
      <PaperLinksBar
        doi={effectiveDoi}
        pmid={effectivePmid}
        pmcId={effectivePmcId}
        arxivId={effectiveArxivId}
        openAlexId={effectiveOpenAlexId}
        title={citationPaper?.title}
      />

      {/* Extracted Paper Keywords -> Multi-select Corpus -> Topic Library */}
      <PaperKeywordsCard />

      {/* Paper Metadata Section */}
      {info && (info.publishYear || info.firstAuthor || info.lastAuthor) && (
        <section className="glass-panel rounded-lg overflow-hidden border border-border bg-card/10 animate-in fade-in duration-300">
          <div className="flex items-center gap-2 px-3.5 py-2 border-b border-border bg-card">
            <BookOpen className="w-3.5 h-3.5 text-secondary-foreground" />
            <span className="text-[10px] font-semibold tracking-wider text-secondary-foreground uppercase">{t('journal.paperInfo')}</span>
          </div>
          <div className="p-3.5 flex flex-col gap-3 text-xs text-foreground">
            {info.publishYear && (
              <div className="flex items-start gap-2.5">
                <Calendar className="w-4 h-4 text-accent/80 mt-0.5 flex-shrink-0" />
                <div>
                  <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.publishYear')}</div>
                  <div className="font-semibold mt-0.5">{t('journal.year', { year: info.publishYear })}</div>
                </div>
              </div>
            )}
            
            {info.firstAuthor && (
              <div className="flex items-start gap-2.5">
                <User className="w-4 h-4 text-accent/80 mt-0.5 flex-shrink-0" />
                <div className="flex-1">
                  <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.firstAuthor')}</div>
                  <div className="font-semibold mt-0.5 select-text">{info.firstAuthor}</div>
                  {info.firstAuthorAffiliation && (
                    <div className="text-[10px] text-secondary-foreground/75 mt-0.5 bg-secondary/30 border border-border/30 rounded px-1.5 py-0.5 inline-block leading-snug select-text">
                      {info.firstAuthorAffiliation}
                    </div>
                  )}
                </div>
              </div>
            )}
            
            {info.lastAuthor && (
              <div className="flex items-start gap-2.5">
                <UserCheck className="w-4 h-4 text-accent/80 mt-0.5 flex-shrink-0" />
                <div className="flex-1">
                  <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.lastAuthor')}</div>
                  <div className="font-semibold mt-0.5 select-text">{info.lastAuthor}</div>
                  {info.lastAuthorAffiliation && (
                    <div className="text-[10px] text-secondary-foreground/75 mt-0.5 bg-secondary/30 border border-border/30 rounded px-1.5 py-0.5 inline-block leading-snug select-text">
                      {info.lastAuthorAffiliation}
                    </div>
                  )}
                </div>
              </div>
            )}
            {info.paperSource && (
              <div className="mt-1 pt-2 border-t border-border/20 text-[9px] text-secondary-foreground/45 flex items-center justify-between uppercase font-sans">
                <span>{t('journal.dataSource')}</span>
                <a 
                  href={info.paperSource === 'openalex' ? 'https://openalex.org/' : 'https://www.crossref.org/'} 
                  target="_blank" 
                  rel="noreferrer" 
                  className="font-bold tracking-wider text-accent hover:underline inline-flex items-center gap-0.5"
                >
                  {info.paperSource}
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Deep Metrics Section */}
      {info && (info.selfCitationRate || info.publicationPeriod || info.reviewSpeed || info.acceptanceRate || (isChineseUi && info.publisher) || info.submissionUrl) && (
        <section className="glass-panel rounded-lg overflow-hidden border border-border bg-card/10 animate-in fade-in duration-300">
          <div className="flex items-center gap-2 px-3.5 py-2 border-b border-border bg-card">
            <TrendingUp className="w-3.5 h-3.5 text-secondary-foreground" />
            <span className="text-[10px] font-semibold tracking-wider text-secondary-foreground uppercase">{t('journal.journalMetrics')}</span>
          </div>
          <div className="p-3.5 flex flex-col gap-3 text-xs">
            {/* Grid for small metrics */}
            <div className="grid grid-cols-2 gap-2.5">
              {info.selfCitationRate && (
                <div className="flex items-center gap-2 p-2 rounded-md bg-secondary/20 border border-border/40">
                  <Percent className="w-3.5 h-3.5 text-accent/80 flex-shrink-0" />
                  <div>
                    <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.selfCitationRate')}</div>
                    <div className="font-semibold text-foreground mt-0.5">{info.selfCitationRate}</div>
                  </div>
                </div>
              )}
              {info.acceptanceRate && (
                <div className="flex items-center gap-2 p-2 rounded-md bg-secondary/20 border border-border/40">
                  <Award className="w-3.5 h-3.5 text-accent/80 flex-shrink-0" />
                  <div>
                    <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.acceptanceRate')}</div>
                    <div className="font-semibold text-foreground mt-0.5">{info.acceptanceRate}</div>
                  </div>
                </div>
              )}
              {info.reviewSpeed && (
                <div className="flex items-center gap-2 p-2 rounded-md bg-secondary/20 border border-border/40 col-span-2">
                  <Clock className="w-3.5 h-3.5 text-accent/80 flex-shrink-0" />
                  <div>
                    <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.reviewSpeed')}</div>
                    <div className="font-semibold text-foreground mt-0.5">{info.reviewSpeed}</div>
                  </div>
                </div>
              )}
              {info.publicationPeriod && (
                <div className="flex items-center gap-2 p-2 rounded-md bg-secondary/20 border border-border/40">
                  <Clock className="w-3.5 h-3.5 text-accent/80 flex-shrink-0" />
                  <div>
                    <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.publicationPeriod')}</div>
                    <div className="font-semibold text-foreground mt-0.5">{info.publicationPeriod}</div>
                  </div>
                </div>
              )}
              {isChineseUi && info.publisher && (
                <div className="flex items-center gap-2 p-2 rounded-md bg-secondary/20 border border-border/40 col-span-2">
                  <Building className="w-3.5 h-3.5 text-accent/80 flex-shrink-0" />
                  <div>
                    <div className="text-[9px] text-secondary-foreground/60 uppercase tracking-wider font-semibold">{t('journal.publisher')}</div>
                    <div className="font-semibold text-foreground mt-0.5">{info.publisher}</div>
                  </div>
                </div>
              )}
            </div>

            {/* Submission Link Button */}
            {info.submissionUrl && (
              <div className="mt-1 pt-2 border-t border-border/20">
                <a
                  href={info.submissionUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-accent/10 hover:bg-accent/20 border border-accent/20 hover:border-accent/40 text-accent font-medium transition-all text-xs text-center"
                >
                  <Send className="w-3 h-3" />
                  {t('journal.submissionUrl')}
                </a>
              </div>
            )}
            {info.journalSource && (
              <div className="mt-1 pt-2 border-t border-border/20 text-[9px] text-secondary-foreground/45 flex items-center justify-between font-sans">
                <span>{t('journal.dataSource')}</span>
                <a 
                  href={info.url || (info.journalSource === 'ablesci' ? 'https://www.ablesci.com/journal' : 'https://www.letpub.com.cn')} 
                  target="_blank" 
                  rel="noreferrer" 
                  className="font-bold text-accent hover:underline inline-flex items-center gap-0.5"
                >
                  {info.journalSource === 'ablesci' ? t('journal.source.ablesci') : 'LetPub'}
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Metadata Section (ISSN / Identifiers) */}
      {info && info.issn && (
        <section className="glass-panel rounded-lg overflow-hidden border border-border bg-card/10">
          <div className="flex items-center gap-2 px-3.5 py-2 border-b border-border bg-card">
            <BookOpen className="w-3.5 h-3.5 text-secondary-foreground" />
            <span className="text-[10px] font-semibold tracking-wider text-secondary-foreground uppercase">{t('journal.metadata')}</span>
          </div>
          <div className="p-3.5 flex flex-col gap-2 font-mono text-xs text-secondary-foreground">
            <div className="flex items-center gap-2">
              <Hash className="w-3.5 h-3.5 opacity-60" />
              <span className="font-semibold select-all">ISSN: {info.issn}</span>
            </div>
            {info.eissn && (
              <div className="flex items-center gap-2">
                <Hash className="w-3.5 h-3.5 opacity-60" />
                <span className="font-semibold select-all">eISSN: {info.eissn}</span>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};

// ── Top-level "Paper & Citations" tab: retraction warning + three subviews ──

export const JournalTab: FunctionComponent = () => {
  const { t } = useI18n();
  const citationState = useStore((state) => state.citationState);
  const [subview, setSubview] = useState<'triage' | 'journal' | 'citations'>('triage');

  // 仅当 OpenAlex 明确返回 is_retracted === true 时展示四元组撤稿记录；未知或查询失败绝不显示“未撤稿”
  const isRetracted = citationState?.paper?.isRetracted === true;
  const rawPaperDoi = citationState?.paper?.doi?.trim();
  const normalizedPaperDoi = rawPaperDoi?.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  const paperQueryDate = formatLocalDate(citationState?.updatedAt);
  const officialRecordUrl = normalizedPaperDoi
    ? `https://doi.org/${normalizedPaperDoi.split('/').map(encodeURIComponent).join('/')}`
    : citationState?.paper?.openAlexId;
  const retractionReportUrl = `https://github.com/itcuihao/chunzen/issues/new?title=${encodeURIComponent(
    `[撤稿数据纠错] ${normalizedPaperDoi || citationState?.paper?.title || ''}`
  )}`;

  return (
    <div className="flex flex-col gap-4 animate-in fade-in duration-200">
      {isRetracted && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200"
        >
          <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="flex flex-col gap-1">
            <span className="text-xs font-semibold leading-snug">
              {t('journal.retractedWarning', { date: paperQueryDate })}
            </span>
            <span className="text-[10px] opacity-85">{t('journal.retractedHint')}</span>
            <div className="flex items-center gap-3 text-[10px] mt-0.5">
              {officialRecordUrl && (
                <a
                  href={officialRecordUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline hover:opacity-80"
                >
                  {t('journal.officialNoticeLink')}
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
              <a
                href={retractionReportUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline opacity-80 hover:opacity-100"
              >
                {t('journal.reportIssueLink')}
              </a>
            </div>
          </div>
        </div>
      )}

      <div className="flex gap-1.5 p-1 rounded-lg border border-border bg-secondary/30">
        <button
          type="button"
          aria-pressed={subview === 'triage'}
          onClick={() => setSubview('triage')}
          className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-semibold transition-colors ${
            subview === 'triage'
              ? 'bg-background text-foreground shadow-sm border border-border/60'
              : 'text-secondary-foreground hover:text-foreground'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          {t('journal.subview.triage')}
        </button>
        <button
          type="button"
          aria-pressed={subview === 'journal'}
          onClick={() => setSubview('journal')}
          className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-semibold transition-colors ${
            subview === 'journal'
              ? 'bg-background text-foreground shadow-sm border border-border/60'
              : 'text-secondary-foreground hover:text-foreground'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          {t('journal.subview.journal')}
        </button>
        <button
          type="button"
          aria-pressed={subview === 'citations'}
          onClick={() => setSubview('citations')}
          className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-semibold transition-colors ${
            subview === 'citations'
              ? 'bg-background text-foreground shadow-sm border border-border/60'
              : 'text-secondary-foreground hover:text-foreground'
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          {t('journal.subview.citations')}
        </button>
      </div>

      {subview === 'triage' ? <PaperTriagePanel /> : subview === 'journal' ? <JournalInfoView /> : <CitationPanel />}
    </div>
  );
};
