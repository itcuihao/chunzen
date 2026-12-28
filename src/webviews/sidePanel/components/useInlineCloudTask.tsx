import { useLayoutEffect, useRef, useState } from 'react';
import type { CloudTaskRequest, CloudTaskResult } from '../../../types/messages';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { onMessage, postMessage } from '../vscode';

type InlineRequest = Extract<CloudTaskRequest, { type: 'cloudPaperQA' | 'cloudFigureAnalyze' }>;
type Input<T = InlineRequest> = T extends InlineRequest ? Omit<T, 'pdfUri' | 'requestId'> : never;

export function useInlineCloudTask(identity: unknown, onClose: () => void) {
  const { t } = useI18n();
  const pdfUri = useStore(s => s.activePdfUri);
  const cloud = useStore(s => s.cloud);
  const pending = useRef<string>();
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState<InlineRequest['type']>();
  const [response, setResponse] = useState<CloudTaskResult>();

  useLayoutEffect(() => {
    pending.current = undefined;
    setBusy(false);
    setLocked(undefined);
    setResponse(undefined);
    return onMessage(msg => {
      if (msg.type !== 'cloudFigureAnalyzeResult' && msg.type !== 'cloudPaperQAResult') return;
      if (!pending.current || msg.pdfUri !== pdfUri || msg.requestId !== pending.current) return;
      pending.current = undefined;
      setBusy(false);
      setResponse(msg);
    });
  }, [identity, pdfUri]);

  function run(input: Input) {
    if (!cloud.enabled || !cloud.hasKey) {
      setLocked(input.type);
      return;
    }
    if (!pdfUri || pending.current) return;
    const requestId = crypto.randomUUID();
    pending.current = requestId;
    setLocked(undefined);
    setResponse(undefined);
    setBusy(true);
    postMessage({ ...input, pdfUri, requestId });
  }

  const upsell = locked && (!cloud.enabled || !cloud.hasKey) && (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-500/10 p-2" role="status">
      <span>{t(locked === 'cloudFigureAnalyze' ? 'cloud.unlockFigure' : 'cloud.unlockQA')}</span>
      <button type="button" className="font-semibold underline underline-offset-2" onClick={() => {
        onClose();
        document.querySelector('.tab-content')?.scrollTo(0, 0);
        useStore.getState().setActiveTab('settings');
      }}>{t('cloud.openSettings')}</button>
    </div>
  );
  const notice = busy ? <p role="status">{t('cloud.loading')}</p> :
    response?.error && <p role="alert" className="text-error">{response.error}</p>;
  return { run, busy, response, upsell, notice };
}
