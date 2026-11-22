import type { UiLanguage } from './schema';
import { DEFAULT_BRAND_NAME } from './ui';
import zhCN from '../../public/_locales/zh_CN/messages.json';
import en from '../../public/_locales/en/messages.json';
import es from '../../public/_locales/es/messages.json';

type ExplicitLanguage = Exclude<UiLanguage, 'auto'>;
type LocaleMessages = Record<string, { message: string }>;

const LOCALES: Record<ExplicitLanguage, LocaleMessages> = {
  'zh-CN': zhCN,
  en,
  es,
};

let currentLanguage: UiLanguage = 'auto';

export function setLanguage(language: UiLanguage): void {
  currentLanguage = language;
}

function formatMessage(template: string, substitutions?: string | string[]): string {
  const values =
    substitutions === undefined
      ? []
      : Array.isArray(substitutions)
        ? substitutions
        : [substitutions];
  return template.replace(/\$(\$|\d+)/g, (_match, token: string) =>
    token === '$' ? '$' : (values[Number(token) - 1] ?? '')
  );
}

export function t(key: string, substitutions?: string | string[]): string {
  if (currentLanguage === 'auto') {
    return globalThis.chrome?.i18n?.getMessage(key, substitutions) || key;
  }

  const message = LOCALES[currentLanguage][key]?.message;
  return message ? formatMessage(message, substitutions) : key;
}

export function localizeDocument(titleKey: string, brandName: string = DEFAULT_BRAND_NAME): void {
  document.documentElement.lang =
    currentLanguage === 'auto'
      ? globalThis.chrome?.i18n?.getUILanguage() || 'zh-CN'
      : currentLanguage;
  document.title = t(titleKey, brandName);
}
