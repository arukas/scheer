import { createLogger } from '../shared/logger';
import { sendTabMessage } from '../shared/messaging';
import type { MessageRequest, MessageType, MessageResponses } from '../shared/messaging';
import { getPageStatus, detectPlatformByHtml } from '../shared/platform';
import type { PageStatus } from '../shared/platform';

const log = createLogger('background/page-status');
const CONTENT_SCRIPT_PATH = 'content-scripts/content.js';
const POLL_INTERVAL_MS = 100;
const MAX_WAIT_MS = 2000;

export interface ActivePageStatus {
  tab: chrome.tabs.Tab;
  status: PageStatus;
  source: 'content' | 'scripting' | 'url';
}

async function waitForContentScript(tabId: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < MAX_WAIT_MS) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'PING' });
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('Receiving end does not exist')) return;
    }
  }
}

export async function sendToContentScript<K extends MessageType>(
  tabId: number,
  message: MessageRequest<K>
): Promise<MessageResponses[K]> {
  try {
    return await sendTabMessage(tabId, message);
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

    await waitForContentScript(tabId);

    try {
      return await sendTabMessage(tabId, message);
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

export async function getActivePageStatus(): Promise<ActivePageStatus | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  const url = tab.url ?? '';

  if (tab.id != null) {
    try {
      const status = await sendToContentScript(tab.id, { type: 'GET_PAGE_STATUS' });
      return { tab, status, source: 'content' };
    } catch {
      // 内容脚本未注入或出错时继续 fallback。
    }
  }

  const tabId = tab.id;
  let usedHtml = false;
  const status = await getPageStatus(url, async () => {
    const html = tabId == null ? null : await getTabHtml(tabId);
    usedHtml = Boolean(html);
    return html ? detectPlatformByHtml(html) : null;
  });
  return { tab, status, source: usedHtml ? 'scripting' : 'url' };
}
