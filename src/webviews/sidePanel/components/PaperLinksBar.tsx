import { FunctionComponent, useMemo } from 'react';
import { ExternalLink, Globe, ShieldCheck } from 'lucide-react';
import { buildAcademicLinks, type AcademicLinksInput } from '../../../services/academicLinks';
import { useI18n } from '../i18n';

interface PaperLinksBarProps extends AcademicLinksInput {
  compact?: boolean;
}

export const PaperLinksBar: FunctionComponent<PaperLinksBarProps> = ({
  doi,
  pmid,
  pmcId,
  arxivId,
  openAlexId,
  title,
  pubPeerUrl,
  compact = false,
}) => {
  const { t } = useI18n();

  const { primary, secondary } = useMemo(
    () => buildAcademicLinks({ doi, pmid, pmcId, arxivId, openAlexId, title, pubPeerUrl }),
    [doi, pmid, pmcId, arxivId, openAlexId, title, pubPeerUrl]
  );

  if (!primary && secondary.length === 0) return null;

  const secondaryHint = (hintKind?: string) =>
    hintKind === 'pubpeer-discussion' ? t('links.pubpeerHint') : t('links.thirdPartyHint');

  if (compact) {
    return (
      <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/60 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {primary && (
            <a
              href={primary.url}
              target="_blank"
              rel="noopener noreferrer"
              title={t('links.doiHint')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-accent/55 bg-accent/15 text-accent text-[11px] font-semibold hover:bg-accent/25 transition-colors max-w-full"
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span className="shrink-0">{t('links.primaryDoi')}</span>
              <span className="font-mono text-[10px] opacity-90 truncate max-w-[180px]">{doi}</span>
              <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
          )}
        </div>
        {secondary.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[10px] text-secondary-foreground/60 mr-0.5 inline-flex items-center gap-1">
              <Globe className="w-2.5 h-2.5" />
              {t('links.thirdParty')}
            </span>
            {secondary.map((link) => (
              <a
                key={link.kind}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                title={secondaryHint(link.hintKind)}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-border/70 bg-secondary/25 text-[10px] text-secondary-foreground hover:text-foreground hover:border-border transition-colors"
              >
                {link.label}
                <ExternalLink className="w-2.5 h-2.5 opacity-60" />
              </a>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border bg-card/20">
      <div className="p-3.5 flex flex-col gap-3">
        {primary && (
          <a
            href={primary.url}
            target="_blank"
            rel="noopener noreferrer"
            title={t('links.doiHint')}
            className="flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg border border-accent/55 bg-accent/12 hover:bg-accent/20 text-accent transition-colors group"
          >
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <div className="min-w-0">
                <div className="text-[11px] font-bold tracking-wide flex items-center gap-1.5">
                  <span>{t('links.primaryDoi')}</span>
                </div>
                <div className="font-mono text-[11px] text-foreground/90 truncate select-all mt-0.5">
                  {doi}
                </div>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 shrink-0 opacity-80 group-hover:opacity-100" />
          </a>
        )}

        {secondary.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-[10px] text-secondary-foreground/65 font-medium">
              <Globe className="w-3 h-3" />
              <span>{t('links.thirdParty')}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {secondary.map((link) => (
                <a
                  key={link.kind}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={secondaryHint(link.hintKind)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border/75 bg-secondary/25 text-[11px] text-secondary-foreground hover:text-foreground hover:border-border transition-colors"
                >
                  <span>{link.label}</span>
                  <ExternalLink className="w-2.5 h-2.5 opacity-60" />
                </a>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
