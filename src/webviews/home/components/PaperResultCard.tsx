import { BookOpen, Check, Download, ExternalLink, Info } from 'lucide-react';
import type { TopicPaper } from '../../../types/models';
import { sources, useHome } from '../store';
import { external, openPdf, send } from '../vscode';

function Integrity({ paper: p }: { paper: TopicPaper }) {
  const t = useHome((s) => s.t);
  if (!['retracted', 'expression-of-concern'].includes(p.retractionStatus)) return null;
  const entry = p.retractionEntry?.status === p.retractionStatus ? p.retractionEntry : undefined;
  const link = p.doi ? 'https://doi.org/' + p.doi : p.url;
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
      <Integrity paper={p} />
      {p.abstract && (
        <details>
          <summary>{t('home.abstract')}</summary>
          <p>{p.abstract}</p>
        </details>
      )}
      <footer className="row wrap">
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
        <div className="row end">
          {p.doi ? (
            <button onClick={() => external('https://doi.org/' + p.doi)}>
              DOI
              <ExternalLink />
            </button>
          ) : (
            p.url && (
              <button onClick={() => external(p.url!)}>
                {t('download.original')}
                <ExternalLink />
              </button>
            )
          )}
          {(p.pubPeerUrl || p.doi) && (
            <button
              onClick={() =>
                external(p.pubPeerUrl ?? 'https://pubpeer.com/search?q=' + encodeURIComponent(p.doi!))
              }
            >
              PubPeer
              <ExternalLink />
            </button>
          )}
        </div>
      </footer>
    </article>
  );
}
