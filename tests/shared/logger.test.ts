import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  redactSensitive,
  truncateBody,
  sanitizePayload,
  buildLogEntry,
  createLogger,
  setLogWriter,
} from '@/shared/logger';
import type { DebugLogs } from '@/shared/schema';

import type { DebugLogEntry } from '@/shared/schema';

const mockAppendDebugLog = vi.fn((entry: DebugLogEntry) => Promise.resolve(entry));
const mockGetDebugLogs = vi.fn(() => Promise.resolve({} as import('@/shared/schema').DebugLogs));

vi.mock('@/shared/storage', () => ({
  appendDebugLog: (entry: DebugLogEntry) => mockAppendDebugLog(entry),
  getDebugLogs: () => mockGetDebugLogs(),
}));

describe('logger helpers', () => {
  it('redacts bearer strings at every array depth and preserves nested arrays', () => {
    expect(sanitizePayload(['Bearer example', ['BEARER example', 'ok']])).toEqual({
      value: ['<redacted>', ['<redacted>', 'ok']],
    });
  });
  it('redacts known credentials from messages, nested strings and string arrays', () => {
    const entry = buildLogEntry(
      'test',
      'error',
      'echo placeholder-secret',
      {
        preview: 'echo placeholder-secret',
        nested: { values: ['placeholder-secret'] },
      },
      ['placeholder-secret']
    );
    expect(JSON.stringify(entry)).not.toContain('placeholder-secret');
    expect(entry.message).toBe('echo <redacted>');
  });
  it('redacts Authorization header', () => {
    const payload = {
      url: 'https://api.example.com/v1/products',
      headers: { Authorization: 'Bearer sk-1234567890' },
    };
    expect(redactSensitive(payload)).toEqual({
      url: 'https://api.example.com/v1/products',
      headers: { Authorization: '<redacted>' },
    });
  });

  it('redacts secret and token fields case-insensitively', () => {
    const payload = {
      apiKey: 'abc',
      API_KEY: 'def',
      secretValue: 'ghi',
      token: 'jkl',
      password: 'mno',
    };
    const result = redactSensitive(payload);
    expect(result.apiKey).toBe('<redacted>');
    expect(result.API_KEY).toBe('<redacted>');
    expect(result.secretValue).toBe('<redacted>');
    expect(result.token).toBe('<redacted>');
    expect(result.password).toBe('<redacted>');
  });

  it('redacts nested objects and arrays', () => {
    const payload = {
      items: [{ secret: 'x' }, { token: 'y' }],
      nested: { apiKey: 'z' },
    };
    const result = redactSensitive(payload);
    expect(result.items).toEqual([{ secret: '<redacted>' }, { token: '<redacted>' }]);
    expect(result.nested).toEqual({ apiKey: '<redacted>' });
  });

  it('truncates long body and responseText', () => {
    const long = 'a'.repeat(3000);
    const payload = { body: long, responseText: long };
    const result = truncateBody(payload);
    expect((result.body as string).length).toBeLessThan(3000);
    expect(result.body).toContain('[truncated]');
    expect(result.responseText).toContain('[truncated]');
  });

  it('sanitizePayload applies both redaction and truncation', () => {
    const payload = {
      secret: 'x',
      body: 'a'.repeat(3000),
    };
    const result = sanitizePayload(payload);
    expect(result?.secret).toBe('<redacted>');
    expect(result?.body).toContain('[truncated]');
  });

  it('buildLogEntry includes timestamp and sanitized payload', () => {
    const entry = buildLogEntry('test', 'info', 'hello', { secret: 'x' });
    expect(entry.context).toBe('test');
    expect(entry.level).toBe('info');
    expect(entry.message).toBe('hello');
    expect(entry.payload?.secret).toBe('<redacted>');
    expect(entry.timestamp).toMatch(/^\d{4}-/);
  });
});

describe('createLogger', () => {
  beforeEach(() => {
    setLogWriter(async (entry) => {
      await mockAppendDebugLog(entry);
    });
    mockAppendDebugLog.mockClear();
    mockGetDebugLogs.mockClear();
  });

  it('writes debug log to storage when enabled and persist are true', async () => {
    mockGetDebugLogs.mockResolvedValue({
      enabled: true,
      persist: true,
      maxEntries: 500,
      level: 'debug',
      entries: [],
    } as DebugLogs);

    const log = createLogger('test');
    log.debug('debug message');

    // wait for async getDebugLogs
    await new Promise((r) => setTimeout(r, 10));
    expect(mockAppendDebugLog).toHaveBeenCalledTimes(1);
    expect(mockAppendDebugLog.mock.calls[0]?.[0].message).toBe('debug message');
  });

  it('does not persist debug log when persist is false', async () => {
    mockGetDebugLogs.mockResolvedValue({
      enabled: true,
      persist: false,
      maxEntries: 500,
      level: 'debug',
      entries: [],
    } as DebugLogs);

    const log = createLogger('test');
    log.debug('debug message');

    await new Promise((r) => setTimeout(r, 10));
    expect(mockAppendDebugLog).not.toHaveBeenCalled();
  });

  it('does not persist debug log when enabled is false', async () => {
    mockGetDebugLogs.mockResolvedValue({
      enabled: false,
      persist: true,
      maxEntries: 500,
      level: 'debug',
      entries: [],
    } as DebugLogs);

    const log = createLogger('test');
    log.debug('debug message');

    await new Promise((r) => setTimeout(r, 10));
    expect(mockAppendDebugLog).not.toHaveBeenCalled();
  });

  it('always persists info/warn/error when enabled and persist are true', async () => {
    mockGetDebugLogs.mockResolvedValue({
      enabled: true,
      persist: true,
      maxEntries: 500,
      level: 'info',
      entries: [],
    } as DebugLogs);

    const log = createLogger('test');
    log.info('info');
    log.warn('warn');
    log.error('error');

    await new Promise((r) => setTimeout(r, 10));
    expect(mockAppendDebugLog).toHaveBeenCalledTimes(3);
  });

  it('sends foreground logs to the background without writing storage', async () => {
    setLogWriter(null);
    mockGetDebugLogs.mockResolvedValue({
      enabled: true,
      persist: true,
      level: 'info',
      entries: [],
      maxEntries: 500,
    });
    const send = vi.fn(async () => ({ success: true }));
    vi.stubGlobal('chrome', { runtime: { sendMessage: send } });
    await createLogger('popup').info('hello', { secret: 'private' });
    expect(send).toHaveBeenCalledWith({
      type: 'APPEND_DEBUG_LOG',
      payload: {
        entry: expect.objectContaining({ message: 'hello', payload: { secret: '<redacted>' } }),
      },
    });
    expect(mockAppendDebugLog).not.toHaveBeenCalled();
  });

  it('reports a failed writer once to console without recursively persisting it', async () => {
    setLogWriter(null);
    mockGetDebugLogs.mockResolvedValue({
      enabled: true,
      persist: true,
      level: 'info',
      entries: [],
      maxEntries: 500,
    });
    const send = vi.fn(async () => {
      throw new Error('quota placeholder-secret');
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage: send } });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createLogger('popup', ['placeholder-secret']).info('hello');
    expect(send).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain('placeholder-secret');
    error.mockRestore();
  });
});
