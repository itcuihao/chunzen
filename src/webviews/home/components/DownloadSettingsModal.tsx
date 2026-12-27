import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import type { DownloadSourceConfig } from '../../../types/models';
import type { ExtToHomeMessage } from '../../../types/messages';
import { patch, useHome } from '../store';
import { send } from '../vscode';

function parse(value: string) {
  if (!value.trim().startsWith('{')) return { Cookie: value.trim() };
  const obj = JSON.parse(value);
  if (
    !obj ||
    Array.isArray(obj) ||
    !Object.keys(obj).length ||
    Object.values(obj).some((v) => typeof v !== 'string')
  )
    throw Error();
  return obj as Record<string, string>;
}
export function DownloadSettingsModal() {
  const { config, t } = useHome();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, set] = useState(config!.settings);
  const [secrets, edit] = useState<Record<string, string | null>>({});
  const [status, update] = useState<Record<string, 'testing' | 'ok' | 'bad'>>({});
  const [saving, busy] = useState(false);
  const [error, warn] = useState('');
  const close = () => patch({ modal: false });
  useEffect(() => {
    dialog.current?.showModal();
    function receive({ data: m }: MessageEvent<ExtToHomeMessage>) {
      if (m.type === 'home-directory-picked') set((d) => ({ ...d, downloadDir: m.downloadDir }));
      if (m.type === 'home-download-source-test-result')
        update((prev) => ({ ...prev, [m.sourceId]: m.ok ? 'ok' : 'bad' }));
      if (m.type === 'home-download-settings-saved' && m.errorMessage) {
        busy(false);
        warn(t('download.saveFailed'));
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [t]);
  function move(i: number, j: number) {
    const sources = [...draft.sources];
    [sources[i], sources[j]] = [sources[j], sources[i]];
    set({ ...draft, sources });
  }
  function add(kind: 'ezproxy' | 'custom-template') {
    set({
      ...draft,
      sources: [
        ...draft.sources,
        {
          kind,
          id: crypto.randomUUID(),
          name: kind === 'ezproxy' ? 'EZproxy' : t('download.custom'),
          enabled: true,
        },
      ],
    });
  }
  function test(source: DownloadSourceConfig) {
    try {
      const raw = secrets[source.id];
      const secretHeaders = raw ? parse(raw) : raw === null ? {} : undefined;
      update({ ...status, [source.id]: 'testing' });
      warn('');
      send({ type: 'home-test-download-source', source, secretHeaders });
    } catch {
      warn(t('download.invalid'));
    }
  }
  function save() {
    try {
      const secretHeaders = Object.fromEntries(
        Object.entries(secrets)
          .filter(([, v]) => v !== '')
          .map(([k, v]) => [k, v === null ? null : parse(v)])
      );
      busy(true);
      send({ type: 'home-save-download-settings', settings: draft, secretHeaders });
    } catch {
      warn(t('download.invalid'));
    }
  }
  return (
    <dialog ref={dialog} onCancel={close} aria-label={t('download.settings')}>
      <div className="row spread">
        <h2>{t('download.settings')}</h2>
        <button onClick={close} title={t('common.close')}>
          <X />
        </button>
      </div>
      <div className="body">
        <label>
          {t('download.dir')}
          <input
            className="grow"
            value={draft.downloadDir}
            onChange={(e) => set({ ...draft, downloadDir: e.target.value })}
          />
          <button onClick={() => send({ type: 'home-pick-download-dir' })}>{t('download.pick')}</button>
        </label>
        <label>
          {t('download.template')}
          <select
            value={draft.filenameTemplate}
            onChange={(e) => set({ ...draft, filenameTemplate: e.target.value })}
          >
            {[
              ...new Set([
                '{year}_{firstAuthor}_{shortTitle}.pdf',
                '{shortTitle}.pdf',
                '{firstAuthor}_{year}_{shortTitle}.pdf',
                draft.filenameTemplate,
              ]),
            ].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.groupByTopic}
            onChange={(e) => set({ ...draft, groupByTopic: e.target.checked })}
          />
          {t('download.group')}
        </label>
        <h2>{t('download.sources')}</h2>
        {draft.sources.map((source, i) => {
          const { id, kind, enabled, name, hasSecretHeaders } = source;
          const custom = kind === 'custom-template' || kind === 'ezproxy';
          const change = (v: Partial<DownloadSourceConfig>) =>
            set({ ...draft, sources: draft.sources.map((s) => (s.id === id ? { ...s, ...v } : s)) });
          return (
            <section key={id}>
              <div className="row wrap">
                <button title={t('download.up')} disabled={!i} onClick={() => move(i, i - 1)}>
                  <ArrowUp />
                </button>
                <button
                  title={t('download.down')}
                  disabled={i === draft.sources.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown />
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => change({ enabled: e.target.checked })}
                  />
                  {name}
                </label>
                <small className="end">
                  {t(`download.${status[id] ?? (enabled ? 'enabled' : 'disabled')}`)}
                </small>
                <button disabled={status[id] === 'testing'} onClick={() => test(source)}>
                  {t('download.test')}
                </button>
                {custom && (
                  <button
                    title={t('common.delete')}
                    onClick={() => {
                      set({ ...draft, sources: draft.sources.filter((s) => s.id !== id) });
                      edit({ ...secrets, [id]: '' });
                    }}
                  >
                    <X />
                  </button>
                )}
              </div>
              {custom && (
                <>
                  <label>
                    {t('download.url')}
                    <input
                      type="url"
                      className="grow"
                      placeholder={
                        kind === 'ezproxy'
                          ? 'https://proxy.example.edu/login?url={url}'
                          : 'https://example.org/pdf/{doi}'
                      }
                      value={source.urlTemplate ?? ''}
                      onChange={(e) => change({ urlTemplate: e.target.value })}
                    />
                  </label>
                  <label>
                    {t('download.secret')}
                    <input
                      className="grow"
                      type="password"
                      autoComplete="new-password"
                      value={secrets[id] ?? ''}
                      onChange={(e) => edit({ ...secrets, [id]: e.target.value })}
                    />
                  </label>
                  {hasSecretHeaders && (
                    <div className="row">
                      {secrets[id] === null ? (
                        t('download.cleared')
                      ) : (
                        <>
                          {t('download.saved')}
                          <button onClick={() => edit({ ...secrets, [id]: null })}>
                            {t('download.clear')}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          );
        })}
        <div className="row">
          <button onClick={() => add('ezproxy')}>
            <Plus />
            EZproxy
          </button>
          <button onClick={() => add('custom-template')}>
            <Plus />
            {t('download.custom')}
          </button>
        </div>
        <p>
          {t('download.secure')} {t('download.compliance')}
        </p>
      </div>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <footer className="row">
        <button className="end" onClick={close}>
          {t('common.cancel')}
        </button>
        <button className="primary" disabled={saving} onClick={save}>
          {t('download.save')}
        </button>
      </footer>
    </dialog>
  );
}
