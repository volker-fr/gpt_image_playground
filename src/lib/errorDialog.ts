import { isRecord } from './isRecord'
import { t, translateMessage } from './i18n'

export function createErrorDialog(title: string, error: unknown, fallback = title) {
  const detail = isRecord(error) ? error.message : error
  const message = translateMessage((typeof detail === 'string' && detail.trim()) || fallback)
  return {
    title,
    message: /[！？!?]$/.test(message) ? message : message.replace(/[.。]*$/, t('。', '.')),
    icon: 'error' as const,
    confirmText: t('我知道了', 'Got it'),
    showCancel: false,
  }
}
