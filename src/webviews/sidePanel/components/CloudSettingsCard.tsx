import { useEffect, useState } from 'react';
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react';
import { AFDIAN_BETA_URL } from '../../../services/cloudService';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { postMessage } from '../vscode';
import { useInlineConfirm } from './useInlineConfirm';

export function CloudSettingsCard() {
  const { t } = useI18n();
  const { enabled, hasKey, loading, status, error } = useStore(s => s.cloud);
  const [code, setCode] = useState('');
  const [order, setOrder] = useState('');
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
      postMessage({ type: 'cloudSaveKey', key: code.trim() });
      setCode('');
    }}>
      <input type="password" autoComplete="off" spellCheck={false} aria-label={t('cloud.code')}
        placeholder={t('cloud.code') + ' · cz_live_…'} value={code} onChange={e => setCode(e.target.value)} />
      <button disabled={loading || !code.trim()}>{t('cloud.save')}</button>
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
    <form className="cloud-row" onSubmit={event => {
      event.preventDefault();
      postMessage({ type: 'cloudRedeemOrder', orderNo: order.trim(), renew: hasKey });
      setOrder('');
    }}>
      <input autoComplete="off" maxLength={128} aria-label={t('cloud.order')} placeholder={t('cloud.order')}
        value={order} onChange={e => setOrder(e.target.value)} />
      <button disabled={loading || !order.trim()}>{hasKey ? t('cloud.renew') : t('cloud.redeem')}</button>
    </form>
    {!hasKey && <button className="cloud-link" type="button" onClick={() => postMessage({ type: 'open-external-url', url: AFDIAN_BETA_URL })}>
      {t('cloud.beta')} <ExternalLink size={12} />
    </button>}
    {loading && <span role="status">{t('cloud.loading')}</span>}
    {error && <p role="alert" className="text-error">{error}</p>}
  </section>;
}
