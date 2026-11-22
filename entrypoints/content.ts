import { defineContentScript } from 'wxt/sandbox';
import { createLogger } from '../src/shared/logger';
import { getPageStatus, isAllowedProductUrl } from '../src/shared/platform';
import type { PageStatus } from '../src/shared/platform';
import { onMessage } from '../src/shared/messaging';
import { extractProduct } from '../src/shared/extract';

function getCurrentPageStatus(): Promise<PageStatus> {
  const url = location.href;
  const html = isAllowedProductUrl(url) ? document.documentElement.outerHTML : undefined;
  return getPageStatus(url, html);
}

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  async main() {
    // 防止重复初始化：扩展重新注入 content script 时避免重复注册监听器
    const win = window as unknown as Record<string, unknown>;
    if (win.__SCHEER_CONTENT_INITIALIZED__) {
      return;
    }
    win.__SCHEER_CONTENT_INITIALIZED__ = true;

    const log = createLogger('content/main');

    // 先注册消息监听，确保即使后面的异步探测失败，popup/background 也能与本脚本通信
    onMessage({
      PING: () => ({ ok: true }),
      GET_PAGE_STATUS: async () => {
        const current = await getCurrentPageStatus();
        log.debug('响应 GET_PAGE_STATUS', current);
        return current;
      },
      GET_PAGE_HTML: () => {
        const html = document.documentElement.outerHTML;
        return {
          url: location.href,
          title: document.title,
          html: html.slice(0, 1_000_000),
          truncated: html.length > 1_000_000,
          originalLength: html.length,
        };
      },
      EXTRACT_PRODUCT: async (message) => {
        const { platform } = message.payload;
        log.info('开始采集商品', { platform, url: location.href });
        const payload = await extractProduct(location.href, platform, document);
        log.info('采集完成', { platform, source_product_id: payload.source_product_id });
        return { success: true, payload };
      },
    });

    try {
      const status = await getCurrentPageStatus();
      log.debug('Content script 注入', { url: location.href });
      log.info('页面状态', status);
    } catch (err) {
      log.error('Content script 初始化探测失败', {
        url: location.href,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
});
