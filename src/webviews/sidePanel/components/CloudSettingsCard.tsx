import { useEffect, useState } from 'react';
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react';
import { AFDIAN_BETA_URL } from '../../../services/cloudService';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { postMessage } from '../vscode';
import { useInlineConfirm } from './useInlineConfirm';

export function CloudSettingsCard() {
  const { t, resolvedUiLanguage } = useI18n();
  const en = resolvedUiLanguage === 'en';
  const placeholder = en ? 'Paste subscription code or order no.' : '粘贴订阅码或订单号';
  const { enabled, hasKey, loading, status, error } = useStore(s => s.cloud);
  const [code, setCode] = useState('');
  const value = code.trim();
  const { isConfirming, trigger } = useInlineConfirm();
  const refresh = () => postMessage({ type: 'cloudGetState' });
  useEffect(refresh, []);
  const pill = !enabled ? t('cloud.off') : !status ? null :
    status.expired ? t('cloud.expired') : status.exhausted ? t('cloud.empty') :
    !status.active ? t('cloud.inactive') : status.remaining_percent <= 15 ? t('cloud.low') : t('cloud.available');

  return <section className="cloud-card cloud-settings glass-panel rounded-lg border border-border shadow-sm p-3.5">
    <div className="cloud-row">
      <Cloud size={16} className="text-accent" />
      <h3 className="font-semibold flex-1">{t('cloud.title')}</h3>
      {hasKey && <button type="button" role="switch" aria-label={t('cloud.enable')} aria-checked={enabled}
        className="cloud-switch" disabled={loading} onClick={() => postMessage({ type: 'cloudSetEnabled', enabled: !enabled })} />}
    </div>
    <p className="text-secondary-foreground">{t('cloud.subtitle')}</p>
    {!hasKey ? <form className="cloud-row" onSubmit={event => {
      event.preventDefault();
      if (loading || !value) return;
      postMessage(value.startsWith('cz_live_')
        ? { type: 'cloudSaveKey', key: value }
        : { type: 'cloudRedeemOrder', orderNo: value });
      setCode('');
    }}>
      <input type="password" autoComplete="off" spellCheck={false} aria-label={placeholder}
        placeholder={placeholder} value={code} onChange={e => setCode(e.target.value)} />
      <button disabled={loading || !value}>{en ? 'Activate' : '激活'}</button>
    </form> : <div className="cloud-row flex-wrap" role="status">
      {status && <span>{status.expires_at ? t('cloud.expires', { date: status.expires_at.slice(0, 10) }) : t('cloud.permanent')}</span>}
      {pill && <span className="cloud-pill">{pill}</span>}
      <button type="button" disabled={loading || !enabled} onClick={refresh} title={t('cloud.refresh')} aria-label={t('cloud.refresh')}>
        <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
      </button>
      <button type="button" disabled={loading} onClick={() => trigger('cloud', () => postMessage({ type: 'cloudClearKey' }))}>
        {isConfirming('cloud') ? t('cloud.confirm') : t('cloud.clear')}
      </button>
    </div>}
    <button className="cloud-link" type="button" onClick={() => {
      postMessage({ type: 'open-external-url', url: AFDIAN_BETA_URL });
      postMessage({ type: 'telemetry', event: 'cloud_cta_click' });
    }}>
      {hasKey ? t('cloud.renew') : t('cloud.beta')} <ExternalLink size={12} />
    </button>
    {loading && <span role="status">{t('cloud.loading')}</span>}
    {error && <p role="alert" className="text-error">{error}</p>}
  </section>;
}
