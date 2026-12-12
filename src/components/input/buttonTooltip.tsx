import type { ReactNode } from 'react'

import { translateMessage } from '../../lib/i18n'
import ViewportTooltip from '../ViewportTooltip'

/** 通用悬浮气泡提示 */
export default function ButtonTooltip({ visible, text }: { visible: boolean; text: ReactNode }) {
  if (!visible) return null

  return (
    <ViewportTooltip visible className="z-10 whitespace-nowrap">
      {typeof text === 'string' ? translateMessage(text) : text}
    </ViewportTooltip>
  )
}
