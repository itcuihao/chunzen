import { useEffect, useState } from 'react';
import { Check, ChevronRight, Cloud, ExternalLink, Minus, QrCode, RefreshCw } from 'lucide-react';
import { AFDIAN_BETA_URL } from '../../../services/cloudService';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { postMessage } from '../vscode';
import { QrCodeSvg } from './QrCodeSvg';
import { useInlineConfirm } from './useInlineConfirm';

function FeatureComparison() {
  const { t } = useI18n();
  const check = <Check size={14} role="img" aria-label={t('cloud.included')} />;
  const minus = <Minus size={14} role="img" aria-label={t('cloud.notIncluded')} className="text-secondary-foreground" />;
  const included = <span className="inline-flex flex-wrap items-center justify-center gap-1">
    <Check size={14} aria-hidden="true" />{t('cloud.included')}
  </span>;

  return <details className="cloud-comparison">
    <summary className="cloud-row">{t('cloud.compare')}<ChevronRight size={14} aria-hidden="true" /></summary>
    <table aria-label={t('cloud.compare')}>
      <thead><tr>
        <th scope="col">{t('cloud.capability')}</th>
        <th scope="col">{t('cloud.ownKey')}</th>
        <th scope="col">{t('cloud.plan')}</th>
      </tr></thead>
      <tbody>
        {(['cloud.reading', 'cloud.tools', 'cloud.tracking'] as const).map(key => (
          <tr key={key}><th scope="row">{t(key)}</th><td>{check}</td><td>{check}</td></tr>
        ))}
        <tr>
          <th scope="row">{t('cloud.setup')}</th>
          <td>{t('cloud.ownSetup')}</td>
          <td>{t('cloud.cloudSetup')}</td>
        </tr>
        {(['cloud.figureDetails', 'cloud.qaDetails', 'cloud.relatedDetails'] as const).map(key => (
          <tr key={key}><th scope="row">{t(key)}</th><td>{minus}</td><td>{included}</td></tr>
        ))}
      </tbody>
    </table>
  </details>;
}

export function CloudSettingsCard() {
  const { t, resolvedUiLanguage } = useI18n();
  const en = resolvedUiLanguage === 'en';
  const placeholder = t('cloud.code');
  const { enabled, hasKey, loading, status, error, saved } = useStore(s => s.cloud);
  const [replacing, setReplacing] = useState(false);
  const [code, setCode] = useState('');
  const [showQr, setShowQr] = useState(false);
  const value = code.trim();
  const { isConfirming, trigger } = useInlineConfirm();
  const refresh = () => postMessage({ type: 'cloudGetState' });
  useEffect(refresh, []);
  useEffect(() => {
    if (saved || !hasKey) {
      setReplacing(false);
      if (saved) setCode('');
    }
  }, [saved, hasKey]);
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
    <FeatureComparison />
    <p className="text-secondary-foreground">{en
      ? '7 days from the first successful task, or until used up. Each new card starts separately.'
      : '首次成功使用后 7 天内有效，用完即止。新卡独立使用，时长和余量不叠加。'}</p>
    {hasKey && <div className="cloud-row flex-wrap" role="status">
      {status && <span>{status.expires_at
        ? t('cloud.expires', { date: new Date(status.expires_at).toLocaleString(resolvedUiLanguage) })
        : (!status.activated_at ? (en ? 'Starts on first use' : '首次使用后起算') : t('cloud.permanent'))}</span>}
      {pill && <span className="cloud-pill">{pill}</span>}
      <button type="button" disabled={loading || !enabled} onClick={refresh} title={t('cloud.refresh')} aria-label={t('cloud.refresh')}>
        <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
      </button>
      <button type="button" disabled={loading} onClick={() => { setCode(''); setReplacing(!replacing); }}>
        {replacing ? (en ? 'Cancel' : '取消') : (en ? 'Change code' : '换码')}
      </button>
      <button type="button" disabled={loading} onClick={() => trigger('cloud', () => postMessage({ type: 'cloudClearKey' }))}>
        {isConfirming('cloud') ? t('cloud.confirm') : t('cloud.clear')}
      </button>
    </div>}
    {(!hasKey || replacing) && <>
      {hasKey && <p>{en ? 'Keep the old code if you want to use it again.' : '换码前请保留旧码，剩余权益可换回旧码继续使用。'}</p>}
      <form className="cloud-row" onSubmit={event => {
        event.preventDefault();
        if (loading || !value) return;
        const save = () => postMessage({ type: 'cloudSaveKey', key: value });
        if (hasKey) trigger('replace', save);
        else save();
      }}>
        <input type="password" autoComplete="off" spellCheck={false} aria-label={placeholder}
          disabled={loading} placeholder={placeholder} value={code} onChange={e => setCode(e.target.value)} />
        <button type="submit" disabled={loading || !value}>
          {hasKey && isConfirming('replace') ? (en ? 'Confirm change' : '确认换码') : (en ? 'Verify and enable' : '验证并启用')}
        </button>
      </form>
    </>}
    <p className="text-secondary-foreground">{en
      ? 'Missing a code or need help? Message the author on Afdian from your purchasing account.'
      : '未收到订阅码或需要补发，请用购买账号在爱发电私信作者。'}</p>
    <button className="cloud-link" type="button" aria-expanded={showQr} onClick={() => {
      const next = !showQr;
      setShowQr(next);
      if (next) postMessage({ type: 'telemetry', event: 'cloud_cta_click' });
    }}>
      <QrCode size={12} /> {hasKey ? t('cloud.buyAgain') : t('cloud.beta')}
    </button>
    {showQr && <div className="cloud-qr-guide" style={{ marginTop: 10, padding: 12, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-elevated, var(--bg))' }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ width: 132, height: 132, padding: 6, borderRadius: 8, background: '#ffffff', flexShrink: 0 }}>
          <QrCodeSvg type="afdian" className="w-full h-full" />
        </div>
        <div style={{ flex: 1, minWidth: 160, fontSize: 12, lineHeight: 1.65 }}>
          <strong style={{ display: 'block', marginBottom: 4 }}>
            {t('cloud.service')}
          </strong>
          <ol style={{ margin: 0, paddingLeft: 16 }}>
            <li>{t('cloud.choosePlan')}</li>
            <li>{en ? 'Copy the code sent automatically by Afdian.' : '复制爱发电自动发送的订阅码。'}</li>
            <li>{en ? 'Paste it above. Use Change code if you already have a card.' : '粘贴后验证并启用。已有卡时请先点「换码」。'}</li>
          </ol>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => postMessage({ type: 'open-external-url', url: AFDIAN_BETA_URL })}>
              {en ? 'Open in Browser' : '在浏览器中打开'} <ExternalLink size={11} />
            </button>
            <button type="button" onClick={() => setShowQr(false)}>
              {en ? 'Collapse' : '收起'}
            </button>
          </div>
        </div>
      </div>
    </div>}
    {loading && <span role="status">{t('cloud.loading')}</span>}
    {error && <p role="alert" className="text-error">{error}</p>}
  </section>;
}
