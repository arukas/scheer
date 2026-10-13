import type {
  Config,
  DebugLogs,
  DebugLogEntry,
  PlatformKey,
  CreateProductPayload,
  CreateProductSuccessResponse,
  TokenStatus,
} from './schema';
import { PLATFORM_KEYS } from './schema';
import type { PageStatus } from './platform';
import type { ConfigImportRequest, ImportPreview } from './integration';
import { DEBUG_LOG_LEVELS } from './schema';
import { isPlainObject } from './config';

export interface MessagePayloads {
  PING: undefined;
  GET_PAGE_STATUS: undefined;
  GET_PAGE_HTML: undefined;
  GET_CONFIG: undefined;
  SET_CONFIG: { config: Config };
  APPEND_DEBUG_LOG: { entry: DebugLogEntry };
  REQUEST_CONFIG_IMPORT: { request: ConfigImportRequest; sourceOrigin: string };
  GET_IMPORT_PREVIEW: { generation: string };
  CONFIRM_CONFIG_IMPORT: { generation: string; fingerprint: string };
  CANCEL_CONFIG_IMPORT: { generation: string };
  GET_DEBUG_LOGS: undefined;
  CLEAR_DEBUG_LOGS: undefined;
  EXPORT_DEBUG_LOGS: undefined;
  EXTRACT_PRODUCT: { platform: PlatformKey };
  CREATE_PRODUCT: undefined;
  TEST_CONFIG: { config: Config };
  GET_TOKEN_STATUS: undefined;
  REFRESH_TOKEN_STATUS: undefined;
}
export type MessageType = keyof MessagePayloads;
export type MessageRequest<K extends MessageType = MessageType> = {
  [P in K]: MessagePayloads[P] extends undefined
    ? { type: P }
    : { type: P; payload: MessagePayloads[P] };
}[K];
export type ScheerMessage = MessageRequest;
export type MessageFailure = { success: false; error: string; code?: string };
export type CreateProductResponse =
  | { success: true; data: CreateProductSuccessResponse; warning?: string }
  | MessageFailure;
export type RefreshTokenStatusResponse = { success: true; data: TokenStatus } | MessageFailure;

export interface MessageResponses {
  PING: { ok: true };
  GET_PAGE_STATUS: PageStatus;
  GET_PAGE_HTML: {
    url: string;
    title: string;
    html: string;
    truncated?: boolean;
    originalLength?: number;
  };
  GET_CONFIG: Config;
  SET_CONFIG: { success: true };
  APPEND_DEBUG_LOG: { success: true };
  REQUEST_CONFIG_IMPORT: { success: true };
  GET_IMPORT_PREVIEW: ImportPreview | null;
  CONFIRM_CONFIG_IMPORT:
    | { status: 'saved' }
    | { status: 'preview_changed'; preview: ImportPreview };
  CANCEL_CONFIG_IMPORT: { success: true };
  GET_DEBUG_LOGS: DebugLogs;
  CLEAR_DEBUG_LOGS: { success: true };
  EXPORT_DEBUG_LOGS: string;
  EXTRACT_PRODUCT: { success: true; payload: CreateProductPayload } | MessageFailure;
  CREATE_PRODUCT: CreateProductResponse;
  TEST_CONFIG: { success: true; data: unknown } | MessageFailure;
  GET_TOKEN_STATUS: TokenStatus | null;
  REFRESH_TOKEN_STATUS: RefreshTokenStatusResponse;
}
export type MessageHandlers = {
  [K in MessageType]?: (
    message: MessageRequest<K>,
    sender: chrome.runtime.MessageSender
  ) => MessageResponses[K] | MessageFailure | Promise<MessageResponses[K] | MessageFailure>;
};

function unwrapResponse<K extends MessageType>(response: unknown): MessageResponses[K] {
  if (response === undefined) throw new Error('消息未收到业务回复');
  if (isPlainObject(response) && response.success === false) {
    throw Object.assign(
      new Error(typeof response.error === 'string' ? response.error : '消息处理失败'),
      typeof response.code === 'string' ? { code: response.code } : {}
    );
  }
  return response as MessageResponses[K];
}

export async function sendMessage<K extends MessageType>(
  message: MessageRequest<K>
): Promise<MessageResponses[K]> {
  return unwrapResponse<K>(await chrome.runtime.sendMessage(message));
}

export async function sendTabMessage<K extends MessageType>(
  tabId: number,
  message: MessageRequest<K>
): Promise<MessageResponses[K]> {
  return unwrapResponse<K>(await chrome.tabs.sendMessage(tabId, message));
}

function validateMessage(message: Record<string, unknown>): void {
  if (message.type === 'SET_CONFIG' || message.type === 'TEST_CONFIG') {
    if (!isPlainObject(message.payload) || !isPlainObject(message.payload.config))
      throw new Error('消息缺少有效 config');
  }
  if (message.type === 'APPEND_DEBUG_LOG') {
    const entry = isPlainObject(message.payload) ? message.payload.entry : null;
    if (
      !isPlainObject(entry) ||
      typeof entry.timestamp !== 'string' ||
      !Number.isFinite(Date.parse(entry.timestamp)) ||
      typeof entry.context !== 'string' ||
      typeof entry.message !== 'string' ||
      !(DEBUG_LOG_LEVELS as readonly unknown[]).includes(entry.level) ||
      (entry.payload !== undefined && !isPlainObject(entry.payload))
    )
      throw new Error('消息缺少有效日志条目');
  }
  if (
    message.type === 'REQUEST_CONFIG_IMPORT' &&
    (!isPlainObject(message.payload) ||
      !isPlainObject(message.payload.request) ||
      typeof message.payload.sourceOrigin !== 'string')
  )
    throw new Error('消息缺少有效导入申请');
  if (
    ['GET_IMPORT_PREVIEW', 'CONFIRM_CONFIG_IMPORT', 'CANCEL_CONFIG_IMPORT'].includes(
      message.type as string
    )
  ) {
    if (
      !isPlainObject(message.payload) ||
      typeof message.payload.generation !== 'string' ||
      !message.payload.generation ||
      message.payload.generation.length > 128
    )
      throw new Error('消息缺少有效导入代次');
    if (
      message.type === 'CONFIRM_CONFIG_IMPORT' &&
      (typeof message.payload.fingerprint !== 'string' ||
        !/^[a-f0-9]{64}$/.test(message.payload.fingerprint))
    )
      throw new Error('消息缺少有效预览指纹');
  }
  if (message.type === 'EXTRACT_PRODUCT') {
    if (
      !isPlainObject(message.payload) ||
      !(PLATFORM_KEYS as readonly unknown[]).includes(message.payload.platform)
    )
      throw new Error('消息缺少有效 platform');
  }
}

/** 先同步判定归属；受理后沿 sendResponse 通道只回复一次。 */
export function onMessage(
  handlers: MessageHandlers,
  authorize?: (message: ScheerMessage, sender: chrome.runtime.MessageSender) => void
): void {
  chrome.runtime.onMessage.addListener((input: unknown, sender, sendResponse) => {
    if (
      !isPlainObject(input) ||
      typeof input.type !== 'string' ||
      !Object.hasOwn(handlers, input.type)
    )
      return false;
    const handler = handlers[input.type as MessageType];
    if (!handler) return false;
    let replied = false;
    const reply = (response: unknown) => {
      if (replied) return;
      replied = true;
      try {
        sendResponse(
          response === undefined ? { success: false, error: '消息处理未返回结果' } : response
        );
      } catch {
        // 发起页面关闭后通道可能消失，不能重试业务操作或再次回复。
      }
    };
    const fail = (error: unknown) =>
      reply({
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? { code: error.code }
          : {}),
      });
    try {
      validateMessage(input);
      const message = input as ScheerMessage;
      authorize?.(message, sender);
      Promise.resolve(handler(message as never, sender)).then(reply, fail);
    } catch (error) {
      fail(error);
    }
    return true;
  });
}
