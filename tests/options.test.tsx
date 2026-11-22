import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Options } from '../entrypoints/options/options';
import { DEFAULT_CONFIG, DEFAULT_DEBUG_LOGS } from '@/shared/schema';
import type { Config } from '@/shared/schema';
import { localizeDocument, setLanguage } from '@/shared/i18n';

vi.mock('@/shared/i18n', () => ({
  t: (key: string, value?: unknown) => (value === undefined ? key : `${key}:${String(value)}`),
  localizeDocument: vi.fn(),
  setLanguage: vi.fn(),
}));

let root: Root;
let container: HTMLDivElement;
let config: Config;
const send = vi.fn<(message: { type: string; payload?: unknown }) => Promise<unknown>>();

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  config = structuredClone(DEFAULT_CONFIG);
  send.mockReset();
  send.mockImplementation(async (message) => {
    if (message.type === 'GET_CONFIG') return structuredClone(config);
    if (message.type === 'GET_DEBUG_LOGS') return structuredClone(DEFAULT_DEBUG_LOGS);
    if (message.type === 'SET_CONFIG') {
      config = structuredClone((message.payload as { config: Config }).config);
      return { success: true };
    }
    throw new Error(`Unhandled ${message.type}`);
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: send },
    tabs: { create: vi.fn() },
  });
  vi.mocked(setLanguage).mockClear();
  vi.mocked(localizeDocument).mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Options />);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('edits and saves the history count limit', async () => {
  const input = container.querySelector<HTMLInputElement>('#history-max-items')!;
  expect(input).not.toBeNull();
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

  await act(async () => {
    valueSetter.call(input, '250');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const save = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === 'save'
  )!;
  await act(async () => {
    save.click();
  });

  expect(config.storage?.max_history_items).toBe(250);
});

it('edits and saves brand and language preferences', async () => {
  const brand = container.querySelector<HTMLInputElement>('#brand-name')!;
  const english = container.querySelector<HTMLInputElement>('input[name="language"][value="en"]')!;
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

  await act(async () => {
    valueSetter.call(brand, 'Acme');
    brand.dispatchEvent(new Event('input', { bubbles: true }));
    english.click();
  });
  const save = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === 'save'
  )!;
  await act(async () => {
    save.click();
  });

  expect(config.ui.brand_name).toBe('Acme');
  expect(config.ui.language).toBe('en');
  expect(setLanguage).toHaveBeenCalledWith('en');
  expect(localizeDocument).toHaveBeenCalledWith('optionsDocumentTitle', 'Acme');
  expect(container.querySelector('.options-title')?.textContent).toBe('optionsTitle:Acme');
});
