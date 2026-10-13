/**
 * 外部配置导入 bridge（Web Accessible Resource，唯一暴露给网页的入口）
 *
 * 能力严格限制为"创建待确认导入请求"：
 * 校验父窗口/协议 → 向后台提出受限申请。
 * 不提供任何读取正式配置/密钥的接口，也不直接写正式配置。
 */

import {
  IMPORT_PROTOCOL,
  IMPORT_PROTOCOL_VERSION,
  ImportError,
  isHttpOrigin,
  sanitizeImportedConfig,
  validateImportRequest,
} from '../../src/shared/integration';
import { sendMessage } from '../../src/shared/messaging';

// 被第三方页面以隐藏 iframe 加载后，通知父页面：扩展已安装且 bridge 可用。
// 不携带任何敏感信息，targetOrigin 用 '*'。
if (window.parent !== window) {
  window.parent.postMessage(
    {
      protocol: IMPORT_PROTOCOL,
      version: IMPORT_PROTOCOL_VERSION,
      type: 'BRIDGE_READY',
      extensionId: chrome.runtime.id,
      extensionVersion: chrome.runtime.getManifest().version,
    },
    '*'
  );
}

window.addEventListener('message', async (event) => {
  // 只接受直接父页面（隐藏 iframe 场景），且来源必须是 HTTP/HTTPS 网站
  if (event.source !== window.parent) return;
  if (!isHttpOrigin(event.origin)) return;

  const send = (payload: Record<string, unknown>) => {
    (event.source as Window).postMessage(
      { protocol: IMPORT_PROTOCOL, version: IMPORT_PROTOCOL_VERSION, ...payload },
      event.origin
    );
  };

  // 尽力提取 requestId，保证错误回复也能关联请求
  const rawRequestId =
    typeof event.data === 'object' && event.data !== null
      ? (event.data as { requestId?: unknown }).requestId
      : undefined;
  const requestId = typeof rawRequestId === 'string' ? rawRequestId : undefined;

  try {
    const msg = validateImportRequest(event.data);
    await sendMessage({
      type: 'REQUEST_CONFIG_IMPORT',
      payload: {
        request: { ...msg, config: sanitizeImportedConfig(msg.config) },
        sourceOrigin: event.origin,
      },
    });

    send({ type: 'IMPORT_REQUEST_ACCEPTED', requestId: msg.requestId });
  } catch (err) {
    send({
      type: 'ERROR',
      requestId,
      code:
        err instanceof ImportError
          ? err.code
          : err instanceof Error && 'code' in err
            ? err.code
            : 'UNKNOWN_ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
