import { create } from 'zustand'
import type { ApiProvider } from '../types'
import { readLocal, writeLocal } from './localRecord'
import { translateAppMessage } from './appMessages'
import { translateImageMessage } from './imageMessages'

export type Language = 'zh-CN' | 'en'

const LANGUAGE_KEY = 'playground-language'
const useLocale = create<{ language: Language }>(() => ({
  language: readLocal(LANGUAGE_KEY) === 'en' ? 'en' : 'zh-CN',
}))

export function useLanguage() {
  return useLocale((state) => state.language)
}

export function setLanguage(language: Language) {
  writeLocal(LANGUAGE_KEY, language)
  useLocale.setState({ language })
}

export function t(zh: string, en: string, ...values: unknown[]) {
  const message = useLocale.getState().language === 'en' ? en : zh
  return values.length ? message.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)])) : message
}

export function localizeApiProviderLabel(provider: ApiProvider, label: string, language = useLocale.getState().language) {
  if (language !== 'en') return label
  if (provider === 'bytedance') return 'ByteDance'
  if (provider === 'sb2api-async') return 'sub2api (async)'
  return label
}

export function translateMessage(message: string) {
  return useLocale.getState().language === 'en' ? translateImageMessage(translateAppMessage(message)) : message
}
