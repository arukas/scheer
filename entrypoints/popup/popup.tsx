import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { sendMessage } from '../../src/shared/messaging';
import type { CreateProductResponse } from '../../src/shared/messaging';
import type { Config, TokenStatus } from '../../src/shared/schema';
import type { PageStatus } from '../../src/shared/platform';
import { serverConfigKey, validateServerReady } from '../../src/shared/config';
import { getPlatformDisplayName } from '../../src/shared/platform-labels';
import { getBrandName } from '../../src/shared/ui';
import { classifyTokenStatus } from '../../src/shared/token-status';
import { localizeDocument, setLanguage, t } from '../../src/shared/i18n';
import './style.css';

localizeDocument('popupDocumentTitle');

/** loading：等待首次查询；unknown：查询失败且无缓存 */
type TokenState = 'loading' | 'unknown' | TokenStatus;

function isServerConfigReady(config: Config): boolean {
  try {
    validateServerReady(config.server);
    return true;
  } catch {
    return false;
  }
}

/** 把 Token 有效期状态转成展示文案与样式级别 */
function getTokenView(state: TokenState): { text: string; className: string } {
  if (state === 'loading') return { text: t('tokenChecking'), className: 'muted' };
  if (state === 'unknown') return { text: t('unknown'), className: 'muted' };

  const view = classifyTokenStatus(state);
  if (view.level === 'permanent') return { text: t('tokenPermanent'), className: 'success' };

  const dateStr = view.expiresAt ? view.expiresAt.toLocaleDateString() : '';
  if (view.level === 'expired') {
    return { text: `⚠️ ${t('tokenExpiredOn', dateStr)}`, className: 'error' };
  }

  const text =
    view.remainingDays >= 1
      ? t('tokenExpiresInDays', [dateStr, String(view.remainingDays)])
      : t('tokenExpiresInHours', [dateStr, String(Math.max(view.remainingHours, 1))]);
  return view.level === 'warning'
    ? { text: `⚠️ ${text}`, className: 'warning' }
    : { text, className: '' };
}

export function Popup() {
  const [status, setStatus] = useState<PageStatus | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [hasHostPermission, setHasHostPermission] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<CreateProductResponse | null>(null);
  const [tokenState, setTokenState] = useState<TokenState>('loading');
  const pageGeneration = useRef(0);
  const sourceGeneration = useRef(0);
  const pageRefresh = useRef<() => Promise<void>>(async () => {});
  const tokenRefresh = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    let disposed = false;
    let configGeneration = 0;
    let tokenGeneration = 0;
    let activeTab: chrome.tabs.Tab | undefined;
    let currentConfig: Config | null = null;
    let tokenInFlight: { key: string; promise: Promise<void> } | null = null;

    async function refreshPage() {
      const generation = ++pageGeneration.current;
      try {
        const [tabs, permission] = await Promise.all([
          chrome.tabs.query({ active: true, currentWindow: true }),
          checkHostPermission(),
        ]);
        if (disposed || generation !== pageGeneration.current) return;
        activeTab = tabs[0];
        setHasHostPermission(permission);
        const pageStatus = await sendMessage({ type: 'GET_PAGE_STATUS' });
        if (!disposed && generation === pageGeneration.current) setStatus(pageStatus);
      } catch (err) {
        if (!disposed && generation === pageGeneration.current)
          setStatus({ url: '', platform: null, canExtract: false, reason: String(err) });
      }
    }

    async function refreshTokenStatus() {
      if (!currentConfig || !isServerConfigReady(currentConfig)) {
        setTokenState('unknown');
        return;
      }
      const key = serverConfigKey(currentConfig.server);
      if (tokenInFlight?.key === key) return tokenInFlight.promise;
      const generation = ++tokenGeneration;
      setTokenState('loading');
      const isCurrent = () => !disposed && generation === tokenGeneration;
      const promise = (async () => {
        try {
          const cached = await sendMessage({ type: 'GET_TOKEN_STATUS' });
          if (!isCurrent()) return;
          if (cached) setTokenState(cached);
        } catch {
          // 缓存读取失败仍可查询实时状态。
        }
        if (!isCurrent()) return;
        try {
          const result = await sendMessage({ type: 'REFRESH_TOKEN_STATUS' });
          if (isCurrent()) setTokenState(result.success ? result.data : 'unknown');
        } catch {
          if (isCurrent()) setTokenState('unknown');
        }
      })();
      tokenInFlight = { key, promise };
      try {
        await promise;
      } finally {
        if (tokenInFlight?.promise === promise) tokenInFlight = null;
      }
    }

    async function refreshConfig(forceToken = false) {
      const generation = ++configGeneration;
      try {
        const cfg = await sendMessage({ type: 'GET_CONFIG' });
        if (disposed || generation !== configGeneration) return;
        const changed =
          !currentConfig || serverConfigKey(currentConfig.server) !== serverConfigKey(cfg.server);
        const platformsChanged =
          currentConfig !== null &&
          JSON.stringify(currentConfig.platforms) !== JSON.stringify(cfg.platforms);
        currentConfig = cfg;
        setLanguage(cfg.ui.language ?? 'auto');
        localizeDocument('popupDocumentTitle', getBrandName(cfg));
        setConfig(cfg);
        if (platformsChanged) void refreshPage();
        if (changed || forceToken) void refreshTokenStatus();
      } catch {
        if (!disposed && generation === configGeneration) {
          currentConfig = null;
          setConfig(null);
          setTokenState('unknown');
        }
      }
    }

    const handleActivated = (info: chrome.tabs.TabActiveInfo) => {
      if (activeTab?.windowId !== undefined && info.windowId !== activeTab.windowId) return;
      if (info.tabId === activeTab?.id) return;
      activeTab = { id: info.tabId, windowId: info.windowId } as chrome.tabs.Tab;
      sourceGeneration.current++;
      setSubmitResult(null);
      setStatus(null);
      void refreshPage();
    };
    const handleUpdated = (tabId: number, changes: chrome.tabs.TabChangeInfo) => {
      if (tabId !== activeTab?.id) return;
      const urlChanged = changes.url !== undefined && changes.url !== activeTab.url;
      const loadingChanged =
        (changes.status === 'loading' || changes.status === 'complete') &&
        changes.status !== activeTab.status;
      if (!urlChanged && !loadingChanged) return;
      if (urlChanged || changes.status === 'loading') {
        sourceGeneration.current++;
        setSubmitResult(null);
        setStatus(null);
      }
      activeTab = { ...activeTab, ...changes };
      void refreshPage();
    };
    const handleConfigChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area !== 'local' || !changes.config) return;
      // 正式配置变更立即使旧回复失效，无需等 GET_CONFIG 完成。
      tokenGeneration++;
      tokenInFlight = null;
      setTokenState('loading');
      void refreshConfig(true);
    };

    pageRefresh.current = refreshPage;
    tokenRefresh.current = refreshTokenStatus;
    void refreshPage();
    void refreshConfig();
    chrome.tabs.onActivated.addListener(handleActivated);
    chrome.tabs.onUpdated.addListener(handleUpdated);
    chrome.storage.onChanged.addListener(handleConfigChanged);

    return () => {
      disposed = true;
      pageGeneration.current++;
      sourceGeneration.current++;
      chrome.tabs.onActivated.removeListener(handleActivated);
      chrome.tabs.onUpdated.removeListener(handleUpdated);
      chrome.storage.onChanged.removeListener(handleConfigChanged);
    };
  }, []);

  async function checkHostPermission(): Promise<boolean> {
    try {
      return await chrome.permissions.contains({ origins: ['https://*/*'] });
    } catch {
      return false;
    }
  }

  async function requestHostPermission() {
    try {
      const granted = await chrome.permissions.request({ origins: ['https://*/*'] });
      if (granted) {
        setHasHostPermission(true);
        await pageRefresh.current();
      }
    } catch (err) {
      console.error('申请权限失败', err);
    }
  }

  async function openOptions() {
    await chrome.windows.create({
      url: chrome.runtime.getURL('/options.html'),
      type: 'popup',
      width: 720,
      height: 760,
      focused: true,
    });
  }

  async function createProduct() {
    if (!configReady || !currentStatus?.canExtract) return;
    setSubmitting(true);
    setSubmitResult(null);
    const generation = sourceGeneration.current;
    try {
      const result = await sendMessage({ type: 'CREATE_PRODUCT' });
      if (generation === sourceGeneration.current) setSubmitResult(result);
    } catch (err) {
      if (generation === sourceGeneration.current)
        setSubmitResult({
          success: false,
          error: err instanceof Error ? err.message : String(err),
        });
    } finally {
      setSubmitting(false);
    }
  }

  const configReady = Boolean(config && isServerConfigReady(config));
  const platformName = status?.platform
    ? getPlatformDisplayName(status.platform, config ?? undefined)
    : null;
  const currentStatus =
    status?.platform && config?.platforms?.[status.platform] === false
      ? {
          ...status,
          canExtract: false,
          reason: t('platformDisabled', platformName ?? status.platform),
        }
      : status;

  const canCreate = configReady && hasHostPermission && currentStatus?.canExtract;

  const tokenView = getTokenView(tokenState);

  return (
    <div className="popup">
      <header className="popup-header">
        <h1 className="popup-title">{getBrandName(config ?? undefined)}</h1>
        <div className="popup-header-actions">
          <span className={`popup-badge ${configReady ? 'ready' : 'not-ready'}`}>
            {t(configReady ? 'configured' : 'notConfigured')}
          </span>
          <button className="popup-btn icon" onClick={openOptions} title={t('openSettings')}>
            ⚙️
          </button>
        </div>
      </header>

      <section className="popup-section">
        <h2 className="popup-section-title">{t('currentPage')}</h2>
        {currentStatus ? (
          <div className="popup-status">
            <div className="popup-row">
              <span className="popup-label">{t('platform')}</span>
              <span className="popup-value">{platformName ?? t('unknown')}</span>
            </div>
            <div className="popup-row">
              <span className="popup-label">{t('extractionStatus')}</span>
              <span className={`popup-value ${currentStatus.canExtract ? 'success' : 'warning'}`}>
                {t(currentStatus.canExtract ? 'extractable' : 'notExtractable')}
              </span>
            </div>
            <div className="popup-row">
              <span className="popup-label">{t('reason')}</span>
              <span className="popup-value muted">{currentStatus.reason}</span>
            </div>
          </div>
        ) : (
          <div className="popup-loading">{t('loading')}</div>
        )}
        {hasHostPermission === false && (
          <div className="popup-permission">
            <p className="popup-permission-text">{t('permissionDescription')}</p>
            <button className="popup-btn full-width" onClick={requestHostPermission}>
              {t('grantAllSites')}
            </button>
          </div>
        )}
      </section>

      {configReady && (
        <section className="popup-section">
          <h2 className="popup-section-title">{t('remoteService')}</h2>
          <button
            className="popup-btn icon"
            onClick={() => void tokenRefresh.current()}
            title={t('refreshTokenStatus')}
            aria-label={t('refreshTokenStatus')}
            disabled={tokenState === 'loading'}
          >
            ↻
          </button>
          <div className="popup-status">
            <div className="popup-row">
              <span className="popup-label">{t('tokenValidity')}</span>
              <span className={`popup-value ${tokenView.className}`}>{tokenView.text}</span>
            </div>
          </div>
        </section>
      )}

      <section className="popup-section">
        <button
          className="popup-btn full-width"
          onClick={createProduct}
          disabled={!canCreate || submitting}
        >
          {t(submitting ? 'submitting' : 'createProduct')}
        </button>
        {!configReady && <p className="popup-hint">{t('configureFirstHint')}</p>}
        {configReady && !hasHostPermission && (
          <p className="popup-hint">{t('grantPermissionHint')}</p>
        )}
        {configReady && hasHostPermission && !currentStatus?.canExtract && (
          <p className="popup-hint">{t('unsupportedPageHint')}</p>
        )}
        {submitResult && (
          <div className={`popup-result ${submitResult.success ? 'success' : 'error'}`}>
            {submitResult.success ? (
              <>
                <p>{t('createSuccess')}</p>
                {submitResult.warning && <p role="status">{submitResult.warning}</p>}
                <p className="popup-result-detail">
                  {t('productId', String(submitResult.data.product_id))}
                </p>
                <p className="popup-result-detail">
                  {t('logId', String(submitResult.data.log_id))}
                </p>
              </>
            ) : (
              <p>{t('createFailed', submitResult.error)}</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

const container = document.getElementById('root');
if (container) createRoot(container).render(<Popup />);
