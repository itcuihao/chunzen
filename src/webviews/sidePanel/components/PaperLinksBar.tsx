import { FunctionComponent, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, ShieldCheck } from 'lucide-react';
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

  const [open, setOpen] = useState(false);
  const dropdown = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!dropdown.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (!primary && secondary.length === 0) return null;

  const secondaryHint = (hintKind?: string) =>
    hintKind === 'pubpeer-discussion' ? t('links.pubpeerHint') : t('links.thirdPartyHint');

  if (compact) {
    return (
      <div className="ml-auto inline-flex items-center gap-1.5 whitespace-nowrap text-[11px]">
        {primary && (
          <a
            href={primary.url}
            target="_blank"
            rel="noopener noreferrer"
            title={t('links.doiHint')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-accent/50 bg-accent/15 text-accent font-semibold hover:bg-accent/25"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            DOI
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
        {secondary.length > 0 && (
          <div
            ref={dropdown}
            className="relative"
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
            }}
          >
            <button
              ref={trigger}
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(value => !value)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-secondary/40 text-foreground hover:border-accent/50"
            >
              {t('links.moreSources')}
              <ChevronDown className={open ? 'w-3 h-3 rotate-180' : 'w-3 h-3'} />
            </button>
            {open && (
              <div className="absolute right-0 top-full mt-1 z-30 min-w-[156px] max-h-[50vh] overflow-y-auto p-1 rounded-lg border border-border bg-card shadow-lg">
                {secondary.map(link => (
                  <a
                    key={link.kind}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={secondaryHint(link.hintKind)}
                    onClick={() => setOpen(false)}
                    className="flex items-center justify-between gap-3 px-2 py-1.5 rounded-md text-foreground hover:bg-secondary focus-visible:bg-secondary"
                  >
                    {link.label}
                    <ExternalLink className="w-3 h-3 opacity-60" />
                  </a>
                ))}
              </div>
            )}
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
        )}
      </div>
    </section>
  );
};
