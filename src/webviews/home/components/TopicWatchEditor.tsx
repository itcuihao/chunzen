import { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type { TopicAutoCheckInterval, TopicWatchAuthor, TopicWatchKind, TopicWatchQuery } from '../../../types/models';
import {
  normalizeExcludeTerms,
  normalizeIssn,
  normalizeWatchKeywords
} from '../../../services/topicWatchRules';
import { useHome } from '../store';

export interface TopicWatchDraft {
  query: string;
  label: string;
  kind: TopicWatchKind;
  keywords: string[];
  excludeTerms: string[];
  issns: string[];
  authors: TopicWatchAuthor[];
  autoCheck: TopicAutoCheckInterval;
}

export function buildDraftFromWatch(watch?: Partial<TopicWatchQuery>): TopicWatchDraft {
  const query = watch?.query?.trim() ?? '';
  const initialKeywords = watch?.keywords?.length
    ? [...watch.keywords]
    : query
      ? query.split(/\s+/).filter(Boolean).slice(0, 12)
      : [];
  return {
    query,
    label: watch?.label ?? '',
    kind: watch?.kind ?? (watch?.issns?.length && !query ? 'journal' : watch?.authors?.length && !query ? 'author' : 'topic'),
    keywords: initialKeywords,
    excludeTerms: watch?.excludeTerms ? [...watch.excludeTerms] : [],
    issns: watch?.issns ? [...watch.issns] : [],
    authors: watch?.authors ? watch.authors.map((a) => ({ ...a })) : [],
    autoCheck: watch?.autoCheck ?? 'manual',
  };
}

interface TopicWatchEditorProps {
  initial: TopicWatchDraft;
  submitLabel: string;
  onSave: (draft: TopicWatchDraft) => void;
  onCancel: () => void;
}

export function TopicWatchEditor({ initial, submitLabel, onSave, onCancel }: TopicWatchEditorProps) {
  const t = useHome((s) => s.t);
  const [kind, setKind] = useState<TopicWatchKind>(initial.kind);
  const [label, setLabel] = useState(initial.label);
  const [keywords, setKeywords] = useState<string[]>(initial.keywords);
  const [keywordInput, setKeywordInput] = useState('');
  const [editingKwIndex, setEditingKwIndex] = useState<number | null>(null);
  const [editingKwValue, setEditingKwValue] = useState('');
  const [excludeTerms, setExcludeTerms] = useState<string[]>(initial.excludeTerms);
  const [excludeInput, setExcludeInput] = useState('');
  const [issns, setIssns] = useState<string[]>(initial.issns);
  const [issnInput, setIssnInput] = useState('');
  const [issnError, setIssnError] = useState(false);
  const [authors, setAuthors] = useState<TopicWatchAuthor[]>(initial.authors);
  const [authorInput, setAuthorInput] = useState('');
  const [autoCheck, setAutoCheck] = useState<TopicAutoCheckInterval>(initial.autoCheck);

  const addKeyword = () => {
    const word = keywordInput.trim().replace(/\s+/g, ' ');
    if (!word) return;
    setKeywords((prev) => normalizeWatchKeywords([...prev, word]) ?? prev);
    setKeywordInput('');
  };

  const commitKeywordEdit = () => {
    if (editingKwIndex === null) return;
    const word = editingKwValue.trim().replace(/\s+/g, ' ');
    setKeywords((prev) => {
      const next = [...prev];
      if (!word) next.splice(editingKwIndex, 1);
      else next[editingKwIndex] = word;
      return normalizeWatchKeywords(next) ?? [];
    });
    setEditingKwIndex(null);
    setEditingKwValue('');
  };

  const addExclude = () => {
    const term = excludeInput.trim().replace(/\s+/g, ' ');
    if (!term) return;
    setExcludeTerms((prev) => normalizeExcludeTerms([...prev, term]) ?? prev);
    setExcludeInput('');
  };

  const addIssn = () => {
    const norm = normalizeIssn(issnInput);
    if (!norm) {
      setIssnError(true);
      return;
    }
    setIssnError(false);
    setIssns((prev) => (prev.includes(norm) ? prev : [...prev, norm].slice(0, 10)));
    setIssnInput('');
  };

  const addAuthor = () => {
    const name = authorInput.trim().replace(/\s+/g, ' ');
    if (!name) return;
    setAuthors((prev) =>
      prev.some((a) => a.name.toLowerCase() === name.toLowerCase())
        ? prev
        : [...prev, { name }].slice(0, 10)
    );
    setAuthorInput('');
  };

  const derivedQuery = keywords.length > 0 ? keywords.join(' ') : initial.query;
  const canSave = Boolean(derivedQuery.trim() || issns.length > 0 || authors.length > 0);

  const handleSubmit = () => {
    if (!canSave) return;
    onSave({
      query: derivedQuery.trim(),
      label: label.trim(),
      kind,
      keywords,
      excludeTerms,
      issns,
      authors,
      autoCheck,
    });
  };

  return (
    <div className="watch-editor" role="region" aria-label={t('home.rules')}>
      <div className="watch-editor-row">
        <span className="watch-editor-label">{t('home.ruleKind')}</span>
        <div className="row wrap watch-kind-group">
          {(['topic', 'journal', 'author'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {t(`home.kind.${k}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="watch-editor-row">
        <label className="watch-editor-label" htmlFor="watch-label-input">{t('home.ruleLabel')}</label>
        <input
          id="watch-label-input"
          type="text"
          value={label}
          placeholder={t('home.labelPlaceholder')}
          onChange={(e) => setLabel(e.target.value)}
        />
      </div>

      <div className="watch-editor-row">
        <span className="watch-editor-label">{t('home.ruleKeywords')}</span>
        <div className="watch-chip-editor">
          {keywords.length > 0 && (
            <div className="row wrap watch-chip-list">
              {keywords.map((kw, index) =>
                editingKwIndex === index ? (
                  <span key={`${kw}-${index}`} className="watch-chip editing">
                    <input
                      autoFocus
                      type="text"
                      value={editingKwValue}
                      aria-label={t('home.ruleKeywords')}
                      onChange={(e) => setEditingKwValue(e.target.value)}
                      onBlur={commitKeywordEdit}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitKeywordEdit();
                        }
                        if (e.key === 'Escape') {
                          setEditingKwIndex(null);
                          setEditingKwValue('');
                        }
                      }}
                    />
                  </span>
                ) : (
                  <span key={`${kw}-${index}`} className="watch-chip">
                    <button
                      type="button"
                      className="chip-text"
                      title={t('home.editChipHint')}
                      onClick={() => {
                        setEditingKwIndex(index);
                        setEditingKwValue(kw);
                      }}
                    >
                      {kw}
                    </button>
                    <button
                      type="button"
                      className="chip-remove"
                      aria-label={t('common.delete')}
                      onClick={() => setKeywords((prev) => prev.filter((_, i) => i !== index))}
                    >
                      <X />
                    </button>
                  </span>
                )
              )}
            </div>
          )}
          <div className="row watch-chip-add">
            <input
              type="text"
              value={keywordInput}
              placeholder={t('home.keywordPlaceholder')}
              onChange={(e) => setKeywordInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addKeyword();
                }
              }}
            />
            <button type="button" onClick={addKeyword} disabled={!keywordInput.trim()}>
              <Plus />
              {t('home.addChip')}
            </button>
          </div>
        </div>
      </div>

      <div className="watch-editor-row">
        <span className="watch-editor-label">{t('home.ruleExclude')}</span>
        <div className="watch-chip-editor">
          {excludeTerms.length > 0 && (
            <div className="row wrap watch-chip-list">
              {excludeTerms.map((term) => (
                <span key={term} className="watch-chip exclude">
                  <span>{term}</span>
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={t('common.delete')}
                    onClick={() => setExcludeTerms((prev) => prev.filter((item) => item !== term))}
                  >
                    <X />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="row watch-chip-add">
            <input
              type="text"
              value={excludeInput}
              placeholder={t('home.excludePlaceholder')}
              onChange={(e) => setExcludeInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addExclude();
                }
              }}
            />
            <button type="button" onClick={addExclude} disabled={!excludeInput.trim()}>
              <Plus />
              {t('home.addChip')}
            </button>
          </div>
        </div>
      </div>

      <div className="watch-editor-row">
        <span className="watch-editor-label">{t('home.ruleIssn')}</span>
        <div className="watch-chip-editor">
          {issns.length > 0 && (
            <div className="row wrap watch-chip-list">
              {issns.map((issn) => (
                <span key={issn} className="watch-chip">
                  <span>{issn}</span>
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={t('common.delete')}
                    onClick={() => setIssns((prev) => prev.filter((item) => item !== issn))}
                  >
                    <X />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="row watch-chip-add">
            <input
              type="text"
              value={issnInput}
              placeholder="0009-8981"
              onChange={(e) => {
                setIssnInput(e.target.value);
                if (issnError) setIssnError(false);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addIssn();
                }
              }}
            />
            <button type="button" onClick={addIssn} disabled={!issnInput.trim()}>
              <Plus />
              {t('home.addChip')}
            </button>
          </div>
          {issnError && <span className="watch-editor-error">{t('home.invalidIssn')}</span>}
        </div>
      </div>

      <div className="watch-editor-row">
        <span className="watch-editor-label">{t('home.ruleAuthor')}</span>
        <div className="watch-chip-editor">
          {authors.length > 0 && (
            <div className="row wrap watch-chip-list">
              {authors.map((a) => (
                <span key={a.name} className="watch-chip">
                  <span>{a.name}</span>
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={t('common.delete')}
                    onClick={() => setAuthors((prev) => prev.filter((item) => item.name !== a.name))}
                  >
                    <X />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="row watch-chip-add">
            <input
              type="text"
              value={authorInput}
              placeholder={t('home.authorPlaceholder')}
              onChange={(e) => setAuthorInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addAuthor();
                }
              }}
            />
            <button type="button" onClick={addAuthor} disabled={!authorInput.trim()}>
              <Plus />
              {t('home.addChip')}
            </button>
          </div>
        </div>
      </div>

      <div className="watch-editor-row">
        <span className="watch-editor-label">{t('home.ruleSchedule')}</span>
        <select
          aria-label={t('home.ruleSchedule')}
          value={autoCheck}
          onChange={(e) => setAutoCheck(e.target.value as TopicAutoCheckInterval)}
        >
          {(['manual', 'daily', 'weekly'] as const).map((k) => (
            <option key={k} value={k}>
              {t(`home.${k}`)}
            </option>
          ))}
        </select>
      </div>

      <div className="row watch-editor-actions">
        <button type="button" className="primary" disabled={!canSave} onClick={handleSubmit}>
          <Check />
          {submitLabel}
        </button>
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
