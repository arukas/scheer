import { defineBackground } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import type { HistoryItem, TokenStatus, ServerConfig } from '../src/shared/schema';
import {
  getConfig,
  setConfig,
  getDebugLogs,
  clearDebugLogs,
  exportDebugLogs,
  appendHistory,
  appendDebugLog,
  queueStateWrite,
  getTokenStatus,
  setTokenStatusForServer,
  getConfigRevision,
} from '../src/shared/storage';
import { createLogger, setLogWriter, sanitizePayload } from '../src/shared/logger';
import { onMessage, sendTabMessage } from '../src/shared/messaging';
import type { MessageRequest, MessageType, MessageResponses } from '../src/shared/messaging';
import { isPlainObject, validateConfig } from '../src/shared/config';
import { getPageStatus } from '../src/shared/platform';
import type { PageStatus } from '../src/shared/platform';
import { submitCreateProduct, testBackendConnection } from '../src/shared/api';
import { extractTokenExpiresAt } from '../src/shared/token-status';
import { t } from '../src/shared/i18n';
import { sanitizeImportedConfig, isHttpOrigin } from '../src/shared/integration';
import type { PendingImport } from '../src/shared/integration';

export default defineBackground(() => {
  const log = createLogger('background/main');

  setLogWriter(appendDebugLog);
  const pendingItem = storage.defineItem<PendingImport | null>(
    'session:pendingExternalConfigImport',
    { fallback: null }
  );

  log.debug('Service Worker 已启动');

  // 消息中转
  onMessage(
    {
      GET_PAGE_STATUS: async () => {
        try {
          const result = await getActivePageStatus();
          if (!result) {
            return {
              url: '',
              platform: null,
              canExtract: false,
              reason: t('activeTabFailed'),
            };
          }
          const { source } = result;
          log.debug(`GET_PAGE_STATUS (from ${source})`, result.status);
          return result.status;
        } catch (err) {
          log.error('GET_PAGE_STATUS 失败', { error: (err as Error).message });
          return {
            url: '',
            platform: null,
            canExtract: false,
            reason: t('activeTabFailed'),
          };
        }
      },
      GET_CONFIG: async () => {
        const config = await getConfig();
        return config;
      },
      SET_CONFIG: async (message) => {
        try {
          await setConfig(message.payload.config);
          return { success: true };
        } catch (err) {
          return { success: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
      APPEND_DEBUG_LOG: async (message) => {
        const entry = message.payload.entry;
        await appendDebugLog({ ...entry, payload: sanitizePayload(entry.payload) });
        return { success: true };
      },
      SET_PENDING_IMPORT: async (message, sender) => {
        if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('bridge.html'))
          throw new Error('只有 bridge 可申请导入');
        const pending = message.payload.pending;
        if (
          !isPlainObject(pending) ||
          typeof pending.requestId !== 'string' ||
          !pending.requestId ||
          typeof pending.sourceOrigin !== 'string' ||
          !isHttpOrigin(pending.sourceOrigin) ||
          !Number.isFinite(pending.receivedAt) ||
          !Number.isFinite(pending.expiresAt) ||
          pending.expiresAt <= pending.receivedAt ||
          (pending.windowId !== undefined && !Number.isInteger(pending.windowId))
        )
          throw new Error('无效 pending');
        const config = sanitizeImportedConfig(pending.config);
        await queueStateWrite(() => pendingItem.setValue({ ...pending, config }));
        return { success: true };
      },
      CLEAR_PENDING_IMPORT: async (_message, sender) => {
        if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('import.html'))
          throw new Error('只有确认页可结束导入');
        await queueStateWrite(() => pendingItem.removeValue());
        return { success: true };
      },
      GET_DEBUG_LOGS: async () => {
        const logs = await getDebugLogs();
        return logs;
      },
      CLEAR_DEBUG_LOGS: async () => {
        await clearDebugLogs();
        return { success: true };
      },
      EXPORT_DEBUG_LOGS: async () => {
        const logs = await getDebugLogs();
        return exportDebugLogs(logs);
      },
      CREATE_PRODUCT: async () => {
        let active: Awaited<ReturnType<typeof getActivePageStatus>> = null;
        try {
          active = await getActivePageStatus();
          if (!active) {
            throw new Error('没有活跃标签页');
          }
          const { tab, status: pageStatus } = active;
          if (!tab.id) {
            throw new Error('没有活跃标签页');
          }
          if (!pageStatus.canExtract || !pageStatus.platform) {
            throw new Error(pageStatus.reason || '当前页面不可采集');
          }

          log.info('请求内容脚本采集商品', { url: pageStatus.url, platform: pageStatus.platform });
          const extractResponse = await sendToContentScript(tab.id, {
            type: 'EXTRACT_PRODUCT',
            payload: { platform: pageStatus.platform },
          });

          if (!extractResponse.success) {
            throw new Error(extractResponse.error || '内容脚本采集失败');
          }

          const payload = extractResponse.payload;
          const config = await getConfig();
          if (!config.server.secret) {
            throw new Error('后端密钥未配置');
          }

          log.info('向后端提交创建商品', {
            url: payload.source_url,
          });
          const result = await submitCreateProduct(payload, config.server);

          let warning: string | undefined;
          try {
            await recordHistory({
              status: 'success',
              source_url: pageStatus.url,
              platform: pageStatus.platform,
              product_id: result.product_id,
              log_id: result.log_id,
              user: result.user,
            });
          } catch (err) {
            warning = t('historySaveWarning');
            log.warn('商品已创建，本地历史保存失败', { error: String(err) });
          }

          log.info('创建商品成功', { product_id: result.product_id });
          return { success: true, data: result, ...(warning ? { warning } : {}) };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          log.error('CREATE_PRODUCT 失败', { error });

          try {
            if (active?.status.platform) {
              await recordHistory({
                status: 'failed',
                source_url: active.status.url,
                platform: active.status.platform,
                error: { message: error },
              });
            }
          } catch {
            // history 记录失败不影响主流程反馈
          }

          return { success: false, error };
        }
      },
      TEST_CONFIG: async (message) => {
        try {
          const config = validateConfig(message.payload.config);

          if (!config.server.secret) {
            throw new Error('后端密钥未配置');
          }
          const revision = getConfigRevision();
          const data = await testBackendConnection(config.server);
          await saveTokenStatus(data, config.server, revision);
          return { success: true, data };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          log.error('TEST_CONFIG 失败', { error });
          return { success: false, error };
        }
      },
      GET_TOKEN_STATUS: async () => {
        return await getTokenStatus();
      },
      REFRESH_TOKEN_STATUS: async () => {
        try {
          const config = await getConfig();
          if (!config.server.secret) {
            throw new Error('后端密钥未配置');
          }
          const revision = getConfigRevision();
          const data = await testBackendConnection(config.server);
          const status = await saveTokenStatus(data, config.server, revision);
          if (!status) throw new Error('配置已变更，请重新查询 Token 状态');
          return { success: true, data: status };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          log.error('REFRESH_TOKEN_STATUS 失败', { error });
          return { success: false, error };
        }
      },
    },
    (message, sender) => {
      if (message.type === 'APPEND_DEBUG_LOG' && sender.id === chrome.runtime.id) return;
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) {
        throw new Error('仅扩展内部页面可提交此请求');
      }
    }
  );

  async function sendToContentScript<K extends MessageType>(
    tabId: number,
    message: MessageRequest<K>
  ): Promise<MessageResponses[K]> {
    const CONTENT_SCRIPT_PATH = 'content-scripts/content.js';
    const POLL_INTERVAL_MS = 100;
    const MAX_WAIT_MS = 2000;

    async function trySend(): Promise<MessageResponses[K]> {
      return sendTabMessage(tabId, message);
    }

    async function waitForContentScript(): Promise<void> {
      const start = Date.now();
      while (Date.now() - start < MAX_WAIT_MS) {
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        try {
          await chrome.tabs.sendMessage(tabId, { type: 'PING' });
          return;
        } catch (pollErr) {
          const msg = pollErr instanceof Error ? pollErr.message : String(pollErr);
          if (!msg.includes('Receiving end does not exist')) return;
        }
      }
    }

    try {
      return await trySend();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (!errorMessage.includes('Receiving end does not exist')) {
        throw new Error(errorMessage, { cause: err });
      }

      log.warn('内容脚本未响应，尝试重新注入', { tabId, error: errorMessage });
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: [CONTENT_SCRIPT_PATH],
        });
      } catch (injectErr) {
        const injectError = injectErr instanceof Error ? injectErr.message : String(injectErr);
        throw new Error(`内容脚本重新注入失败：${injectError}`, { cause: injectErr });
      }

      await waitForContentScript();

      try {
        return await trySend();
      } catch (retryErr) {
        const retryError = retryErr instanceof Error ? retryErr.message : String(retryErr);
        throw new Error(`内容脚本重新注入后仍无法通信：${retryError}`, { cause: retryErr });
      }
    }
  }

  async function getTabHtml(tabId: number): Promise<string | null> {
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => document.documentElement?.outerHTML ?? '',
      });
      const html = result?.result;
      return typeof html === 'string' && html.length > 0 ? html : null;
    } catch {
      return null;
    }
  }

  async function getActivePageStatus(): Promise<{
    tab: chrome.tabs.Tab;
    status: PageStatus;
    source: 'content' | 'scripting' | 'url';
  } | null> {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return null;
    const url = tab.url ?? '';

    // 1. 优先让内容脚本做 DOM 指纹探测
    if (tab.id) {
      try {
        const status = await sendToContentScript(tab.id, {
          type: 'GET_PAGE_STATUS',
        });
        return { tab, status, source: 'content' };
      } catch {
        // 内容脚本未注入或出错时继续 fallback
      }
    }

    // 2. Fallback：通过 scripting.executeScript 直接读取页面 HTML 做探测
    if (tab.id) {
      const html = await getTabHtml(tab.id);
      if (html) {
        const status = await getPageStatus(url, html);
        return { tab, status, source: 'scripting' };
      }
    }

    // 3. 最后只能按 URL 规则兜底
    const status = await getPageStatus(url);
    return { tab, status, source: 'url' };
  }

  /**
   * 从当前用户信息接口响应中解析 token_expires_at 并缓存。
   * 字段缺失或无法解析时按永久有效（expires_at 为 null）处理。
   */
  async function saveTokenStatus(
    meResponse: unknown,
    server: ServerConfig,
    revision: number
  ): Promise<TokenStatus | null> {
    const status: TokenStatus = {
      expires_at: extractTokenExpiresAt(meResponse),
      checked_at: new Date().toISOString(),
    };
    try {
      if (!(await setTokenStatusForServer(status, server, revision))) return null;
    } catch (err) {
      log.warn('缓存 Token 有效期状态失败', { error: (err as Error).message });
    }
    return status;
  }

  async function recordHistory(
    partial: Omit<HistoryItem, 'id' | 'created_at' | 'updated_at'>
  ): Promise<void> {
    const now = new Date().toISOString();
    const id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const item: HistoryItem = {
      ...partial,
      id,
      created_at: now,
      updated_at: now,
    } as HistoryItem;

    await appendHistory(item);
  }
});
