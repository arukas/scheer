import { defineBackground } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import type { HistoryItem, TokenStatus, ServerConfig } from '../src/shared/schema';
import {
  getConfig,
  setConfig,
  writeConfig,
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
import { mergeImportedConfig, validateConfig } from '../src/shared/config';
import { getPageStatus } from '../src/shared/platform';
import type { PageStatus } from '../src/shared/platform';
import { submitCreateProduct, testBackendConnection } from '../src/shared/api';
import { extractTokenExpiresAt } from '../src/shared/token-status';
import { t } from '../src/shared/i18n';
import {
  sanitizeImportedConfig,
  isHttpOrigin,
  validateImportRequest,
  ImportError,
  PENDING_IMPORT_TTL_MS,
  IMPORT_PAGE_PATH,
  BRIDGE_PAGE_PATH,
  importPreviewFingerprint,
} from '../src/shared/integration';
import type { PendingImport, ImportPreview } from '../src/shared/integration';

export default defineBackground(() => {
  const log = createLogger('background/main');

  setLogWriter(appendDebugLog);
  const pendingItem = storage.defineItem<PendingImport | null>(
    'session:pendingExternalConfigImport',
    { fallback: null }
  );
  let acceptingImport = false;

  // 关闭事件与状态写入共享顺序，只清除对应窗口的请求。
  chrome.windows.onRemoved.addListener((windowId) => {
    void queueStateWrite(async () => {
      const pending = await pendingItem.getValue();
      if (pending?.windowId === windowId) await pendingItem.removeValue();
    }).catch((err) => log.warn('导入窗口清理失败', { error: String(err) }));
  });

  async function readPending(): Promise<PendingImport | null> {
    const pending = await pendingItem.getValue();
    if (pending && pending.expiresAt <= Date.now()) {
      await pendingItem.removeValue();
      if (pending.windowId !== undefined)
        await chrome.windows.remove(pending.windowId).catch(() => {});
      return null;
    }
    return pending;
  }

  async function matchingPending(
    generation: string,
    sender: chrome.runtime.MessageSender
  ): Promise<PendingImport | null> {
    // 先核对身份，旧页面的过期读取不能清除后来请求。
    const pending = await pendingItem.getValue();
    if (!pending || pending.generation !== generation) return null;
    if (sender.tab?.windowId !== pending.windowId) throw new Error('导入窗口身份不符');
    return readPending();
  }

  async function preview(pending: PendingImport): Promise<ImportPreview> {
    const current = await getConfig();
    const merged = validateConfig(mergeImportedConfig(current, pending.config));
    return {
      pending,
      current,
      merged,
      fingerprint: await importPreviewFingerprint(current, merged, pending.config),
    };
  }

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
          if (
            result.status.platform &&
            (await getConfig()).platforms?.[result.status.platform] === false
          )
            return {
              ...result.status,
              canExtract: false,
              reason: t('platformDisabled', result.status.platform),
            };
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
      REQUEST_CONFIG_IMPORT: async (message) => {
        if (acceptingImport) throw new ImportError('IMPORT_BUSY');
        acceptingImport = true;
        try {
          return await queueStateWrite(async () => {
            const { sourceOrigin } = message.payload;
            if (!isHttpOrigin(sourceOrigin) || new URL(sourceOrigin).origin !== sourceOrigin)
              throw new ImportError('INVALID_MESSAGE', 'invalid source origin');
            const request = validateImportRequest(message.payload.request);
            const config = sanitizeImportedConfig(request.config);
            validateConfig(mergeImportedConfig(await getConfig(), config));
            const existing = await readPending();
            if (existing) {
              let alive = true;
              if (existing.windowId !== undefined) {
                try {
                  await chrome.windows.get(existing.windowId);
                } catch {
                  alive = false;
                }
              }
              if (alive) throw new ImportError('IMPORT_BUSY');
              await pendingItem.removeValue();
            }
            const receivedAt = Date.now();
            const pending: PendingImport = {
              generation: crypto.randomUUID(),
              requestId: request.requestId,
              sourceOrigin,
              receivedAt,
              expiresAt: receivedAt + PENDING_IMPORT_TTL_MS,
              config,
            };
            await pendingItem.setValue(pending);
            let windowId: number | undefined;
            try {
              const win = await chrome.windows.create({
                url: chrome.runtime.getURL(`${IMPORT_PAGE_PATH}?generation=${pending.generation}`),
                type: 'popup',
                width: 520,
                height: 680,
                focused: true,
              });
              windowId = win?.id;
              if (windowId === undefined) throw new Error('确认窗口未创建');
              await pendingItem.setValue({ ...pending, windowId });
            } catch (err) {
              if (windowId !== undefined) await chrome.windows.remove(windowId).catch(() => {});
              try {
                if ((await pendingItem.getValue())?.generation === pending.generation)
                  await pendingItem.removeValue();
              } catch (cleanupError) {
                void log.warn('导入回滚失败', { error: String(cleanupError) });
              }
              throw err;
            }
            return { success: true as const };
          });
        } finally {
          acceptingImport = false;
        }
      },
      GET_IMPORT_PREVIEW: (message, sender) =>
        queueStateWrite(async () => {
          const pending = await matchingPending(message.payload.generation, sender);
          return pending ? preview(pending) : null;
        }),
      CONFIRM_CONFIG_IMPORT: (message, sender) =>
        queueStateWrite(async () => {
          const pending = await matchingPending(message.payload.generation, sender);
          if (!pending) throw new ImportError('REQUEST_EXPIRED', '导入请求已失效');
          const latest = await preview(pending);
          if (pending.expiresAt <= Date.now()) {
            await readPending();
            throw new ImportError('REQUEST_EXPIRED', '导入请求已失效');
          }
          if (latest.fingerprint !== message.payload.fingerprint)
            return { status: 'preview_changed', preview: latest };
          await writeConfig(latest.merged);
          await pendingItem.removeValue();
          return { status: 'saved' };
        }),
      CANCEL_CONFIG_IMPORT: (message, sender) =>
        queueStateWrite(async () => {
          const pending = await matchingPending(message.payload.generation, sender);
          if (!pending) throw new ImportError('REQUEST_EXPIRED', '导入请求已失效');
          await pendingItem.removeValue();
          return { success: true };
        }),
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
          if ((await getConfig()).platforms?.[pageStatus.platform] === false)
            throw new Error(t('platformDisabled', pageStatus.platform));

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
          if (config.platforms?.[pageStatus.platform] === false)
            throw new Error(t('platformDisabled', pageStatus.platform));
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
      const url = new URL(sender.url);
      const page = url.pathname;
      if (page === `/${BRIDGE_PAGE_PATH}` && message.type !== 'REQUEST_CONFIG_IMPORT')
        throw new Error('bridge 只能申请导入');
      if (
        message.type === 'REQUEST_CONFIG_IMPORT' &&
        (page !== `/${BRIDGE_PAGE_PATH}` || !Number.isInteger(sender.tab?.id) || !sender.frameId)
      )
        throw new Error('只有网页内的 bridge 可申请导入');
      if (
        message.type === 'GET_IMPORT_PREVIEW' ||
        message.type === 'CONFIRM_CONFIG_IMPORT' ||
        message.type === 'CANCEL_CONFIG_IMPORT'
      ) {
        if (
          page !== `/${IMPORT_PAGE_PATH}` ||
          url.searchParams.get('generation') !== message.payload.generation
        )
          throw new Error('只有对应确认页可处理导入');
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
