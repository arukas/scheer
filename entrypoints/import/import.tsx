/**
 * 外部配置导入确认页（扩展内部页面，不对外暴露）
 *
 * URL 只携带扩展生成的代次，配置预览与确认均由后台核对身份和最新状态。
 */

import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { sendMessage } from '../../src/shared/messaging';
import {
  flattenImportedConfig,
  getConfigValueByPath,
  maskSecret,
} from '../../src/shared/integration';
import type { ImportPreview } from '../../src/shared/integration';
import { getServerTargets } from '../../src/shared/config';
import { getBrandName } from '../../src/shared/ui';
import { localizeDocument, setLanguage, t } from '../../src/shared/i18n';
import './style.css';

localizeDocument('importDocumentTitle');
const generation = new URL(location.href).searchParams.get('generation') ?? '';

type PageState = 'loading' | 'ready' | 'expired' | 'done';

function formatValue(value: unknown, sensitive: boolean): string {
  if (sensitive) {
    return typeof value === 'string' ? maskSecret(value) : '••••••••';
  }
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

function isSameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  }
  return a === b;
}

function ImportPage() {
  const [state, setState] = useState<PageState>('loading');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void load().catch((err) => setStatus(t('importFailed', String(err))));
  }, []);

  async function load() {
    const latest = generation
      ? await sendMessage({ type: 'GET_IMPORT_PREVIEW', payload: { generation } })
      : null;
    if (!latest) {
      setState('expired');
      return;
    }
    setLanguage(latest.current.ui.language ?? 'auto');
    localizeDocument('importDocumentTitle', getBrandName(latest.current));
    setPreview(latest);
    setState('ready');
  }

  async function cancel() {
    setBusy(true);
    try {
      await sendMessage({ type: 'CANCEL_CONFIG_IMPORT', payload: { generation } });
      window.close();
    } catch (err) {
      setStatus(t('importFailed', String(err)));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setStatus('');
    try {
      const result = await sendMessage({
        type: 'CONFIRM_CONFIG_IMPORT',
        payload: { generation, fingerprint: preview.fingerprint },
      });
      if (result.status === 'preview_changed') {
        setPreview(result.preview);
        setStatus(t('importPreviewChanged'));
        return;
      }
      setState('done');
      setTimeout(() => window.close(), 700);
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'REQUEST_EXPIRED')
        setState('expired');
      setStatus(t('importFailed', (err as Error).message));
    } finally {
      setBusy(false);
    }
  }

  if (state === 'loading') {
    return (
      <div className="import-loading" role="status">
        {status || t('loading')}
      </div>
    );
  }

  if (state === 'expired') {
    return (
      <main className="import">
        <h1 className="import-title">{t('importExpiredTitle')}</h1>
        <p className="import-hint">{t('importExpiredMessage')}</p>
      </main>
    );
  }

  const pending = preview?.pending;
  const config = preview?.current;
  const rows = pending ? flattenImportedConfig(pending.config) : [];
  const baseWillChange =
    !!pending?.config.server?.base && !!config && pending.config.server.base !== config.server.base;

  return (
    <main className="import">
      <h1 className="import-title">{t('importRequestTitle')}</h1>
      <p className="import-hint">{t('importRequestHint')}</p>

      <section className="import-section">
        <div className="import-label">{t('importSourceOrigin')}</div>
        <div className="import-value import-origin">{pending?.sourceOrigin}</div>
      </section>

      {baseWillChange && <p className="import-warning">{t('importBaseChangeWarning')}</p>}

      <section className="import-section">
        <div className="import-label">{t('importChangesTitle')}</div>
        {rows.map((row) => {
          const newText = formatValue(row.value, row.sensitive);
          const oldValue = config ? getConfigValueByPath(config, row.path) : undefined;
          const showOld =
            !row.sensitive && !isSameValue(oldValue, row.value) && oldValue !== undefined;
          return (
            <div className="import-row" key={row.path}>
              <div className="import-row-path">{row.path}</div>
              <div className="import-row-value">
                {showOld && (
                  <>
                    <span className="import-old">
                      {formatValue(oldValue, false) || t('importEmptyValue')}
                    </span>
                    <span className="import-arrow">→</span>
                  </>
                )}
                <span>{newText || t('importEmptyValue')}</span>
              </div>
            </div>
          );
        })}
      </section>

      {config && pending && (
        <section className="import-section">
          <div className="import-label">{t('finalRequestTargets')}</div>
          {getServerTargets(preview!.merged.server).map((target, i) => (
            <div className="import-value" key={i}>
              {target}
            </div>
          ))}
        </section>
      )}

      <p className="import-hint">{t('importTrustHint')}</p>

      <div className="import-actions">
        <button
          type="button"
          className="import-btn secondary"
          onClick={cancel}
          disabled={busy || state === 'done'}
        >
          {t('cancel')}
        </button>
        <button
          type="button"
          className="import-btn"
          onClick={confirm}
          disabled={busy || state === 'done'}
        >
          {t('importConfirm')}
        </button>
      </div>

      {state === 'done' && <div className="import-status">{t('importSaved')}</div>}
      {status && <div className="import-status">{status}</div>}
    </main>
  );
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<ImportPage />);
}
