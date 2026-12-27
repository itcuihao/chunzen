import { ArrowLeft, BookOpen, FolderOpen, Maximize2, Settings2 } from 'lucide-react';
import { patch, useHome } from '../store';
import { send } from '../vscode';
export function HomeTopBar() {
  const { tab, t } = useHome();
  return (
    <header>
      <strong>
        <BookOpen />
        {t('home.title')}
      </strong>
      <nav>
        {(['discover', 'library'] as const).map((id) => (
          <button key={id} aria-pressed={id === tab} onClick={() => patch({ tab: id })}>
            {t(`home.${id}`)}
          </button>
        ))}
      </nav>
      <div className="row">
        <button title={t('download.settings')} onClick={() => patch({ modal: true })}>
          <Settings2 />
          <span>{t('download.settings')}</span>
        </button>
        <button title={t('home.local')} onClick={() => send({ type: 'home-open-local-pdf-dialog' })}>
          <FolderOpen />
          <span>{t('home.local')}</span>
        </button>
        <button title={t('home.back')} onClick={() => send({ type: 'home-return-to-reader' })}>
          <ArrowLeft />
          <span>{t('home.back')}</span>
        </button>
        <button
          aria-label={t('home.fullscreen')}
          title={t('home.fullscreen')}
          onClick={() => send({ type: 'home-toggle-fullscreen' })}
        >
          <Maximize2 />
        </button>
      </div>
    </header>
  );
}
