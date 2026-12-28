import { BookOpen, Check, Download, ExternalLink, Info, ShieldCheck, Tag } from 'lucide-react';
import type { TopicPaper } from '../../../types/models';
import { buildAcademicLinks, buildCanonicalDoiUrl } from '../../../services/academicLinks';
import { search, sources, useHome } from '../store';
import { external, openPdf, send } from '../vscode';

function Integrity({ paper: p }: { paper: TopicPaper }) {
  const t = useHome((s) => s.t);
  if (!['retracted', 'expression-of-concern'].includes(p.retractionStatus)) return null;
  const entry = p.retractionEntry?.status === p.retractionStatus ? p.retractionEntry : undefined;
  const link = buildCanonicalDoiUrl(p.doi);
  return (
    <div className="notice row wrap">
      <Info />
      {entry ? 'Retraction Watch' : 'OpenAlex'} ·{' '}
      {entry?.nature || (p.retractionStatus === 'retracted' ? 'Retracted' : 'Expression of Concern')} ·{' '}
      {entry?.retractionDate || t('home.undated')}
      {link && (
        <button onClick={() => external(link)}>
          {t('home.official')}
          <ExternalLink />
        </button>
      )}
    </div>
  );
}

export function PaperResultCard({ paper: p }: { paper: TopicPaper }) {
  const { t, tasks, matches, result } = useHome();
  const task = tasks[p.id];
  const path = task?.localPath ?? matches[p.id];
  const download = (openAfterDownload: boolean) =>
    send({ type: 'home-download-paper', paper: p, topic: result?.query, openAfterDownload });
  const authorsLine =
    p.authors.length > 5 ? `${p.authors.slice(0, 5).join(', ')} et al.` : p.authors.join(', ');

  const openAlexId = p.id.startsWith('oa:') ? p.id.slice(3) : undefined;
  const { primary, secondary } = buildAcademicLinks({
    doi: p.doi,
    pmid: p.pmid,
    pmcId: p.pmcId,
    arxivId: p.arxivId,
    openAlexId,
    title: p.title,
    pubPeerUrl: p.pubPeerUrl,
  });

  const secondaryHint = (hintKind?: string) =>
    hintKind === 'pubpeer-discussion' ? t('links.pubpeerHint') : t('links.thirdPartyHint');

  return (
    <article>
      <h3>{p.title}</h3>
      {authorsLine && <p>{authorsLine}</p>}
      <div className="row wrap meta">
        {[p.venue, p.year, p.citedByCount != null ? t('home.citations', { n: p.citedByCount }) : null]
          .filter(Boolean)
          .join(' · ')}
        {p.sources.map((k) => (
          <small key={k}>{sources[k]}</small>
        ))}
      </div>
      {p.keywords && p.keywords.length > 0 && (
        <div className="row wrap keyword-row">
          <Tag />
          {p.keywords.slice(0, 6).map((kw) => (
            <button key={kw} className="kw-chip" onClick={() => search(kw)}>
              {kw}
            </button>
          ))}
        </div>
      )}
      <Integrity paper={p} />
      {p.abstract && (
        <details>
          <summary>{t('home.abstract')}</summary>
          <p>{p.abstract}</p>
        </details>
      )}
      <footer className="row wrap">
        <div className="row wrap card-actions">
        {path ? (
          <>
            <Check />
            {t('download.done')}
            <button className="primary" onClick={() => openPdf(path)}>
              <BookOpen />
              {t('download.open')}
            </button>
          </>
        ) : task?.status === 'downloading' ? (
          <>
            <progress aria-label={t('download.only')} max={100} value={task.progress} />
            <button onClick={() => send({ type: 'home-download-cancel', paperId: p.id })}>
              {t('common.cancel')}
            </button>
          </>
        ) : task?.status === 'needs-auth' ? (
          <div className="notice row wrap">
            {task.sourceName} · {t('download.auth')}
            <button onClick={() => send({ type: 'home-open-auth-url', paperId: p.id })}>
              {t('download.browser')}
              <ExternalLink />
            </button>
            <button onClick={() => download(false)}>{t('home.retry')}</button>
          </div>
        ) : (
          <>
            {task?.status === 'error' && <div className="notice">{t('download.failed')}</div>}
            <button className="primary" onClick={() => download(true)}>
              <BookOpen />
              {t('download.read')}
            </button>
            <button onClick={() => download(false)}>
              <Download />
              {t('download.only')}
            </button>
          </>
        )}
        </div>
        <div className="row wrap link-group">
          {primary && (
            <button
              className="doi-primary"
              title={t('links.doiHint')}
              onClick={() => external(primary.url)}
            >
              <ShieldCheck />
              {t('links.primaryDoi')}
              <ExternalLink />
            </button>
          )}
          {!primary && p.url && !secondary.some(link => link.url === p.url) && (
            <button className="secondary-link" title={t('links.thirdPartyHint')} onClick={() => external(p.url!)}>
              {t('topic.openLink')}
              <ExternalLink />
            </button>
          )}
          {secondary.length > 0 && (
            <div className="row wrap secondary-links">
              {secondary.map((link) => (
                <button
                  key={link.kind}
                  className="secondary-link"
                  title={secondaryHint(link.hintKind)}
                  onClick={() => external(link.url)}
                >
                  {link.label}
                  <ExternalLink />
                </button>
              ))}
            </div>
          )}
        </div>
      </footer>
    </article>
  );
}
