import { t } from '../../lib/i18n'

interface LightboxToolbarProps {
  isFit: boolean
  isOriginal: boolean
  canZoomIn: boolean
  percent?: number
  imageSize?: string
  onFit: () => void
  onOriginal: () => void
  onZoomOut: () => void
  onZoomIn: () => void
}

const buttonClass = 'min-h-9 min-w-9 rounded-md px-1.5 font-medium hover:bg-white/15 aria-pressed:bg-blue-600 disabled:opacity-45 sm:px-2'

export default function LightboxToolbar({ isFit, isOriginal, canZoomIn, percent, imageSize, onFit, onOriginal, onZoomOut, onZoomIn }: LightboxToolbarProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[max(0.75rem,var(--safe-area-bottom))] z-10 flex justify-center px-2">
      <div data-lightbox-control role="group" aria-label={t('lightbox.zoomControls')} className="scrim-chip pointer-events-auto flex max-w-full items-center gap-0.5 rounded-xl p-1 text-xs tabular-nums shadow-lg sm:gap-1 sm:text-sm">
        <button type="button" className={buttonClass} aria-label={t('lightbox.fitToScreen')} aria-pressed={isFit} onClick={onFit}>{t('lightbox.fit')}</button>
        <button type="button" className={`${buttonClass} text-lg`} aria-label={t('lightbox.zoomOut')} disabled={isFit} onClick={onZoomOut}>−</button>
        <button type="button" className={buttonClass} aria-label={t('lightbox.originalSize')} aria-pressed={isOriginal} disabled={!imageSize} onClick={onOriginal}>100%</button>
        <button type="button" className={`${buttonClass} text-lg`} aria-label={t('lightbox.zoomIn')} disabled={!canZoomIn} onClick={onZoomIn}>+</button>
        {(imageSize || percent !== undefined) && (
          <span className="ml-0.5 flex items-center gap-1.5 whitespace-nowrap border-l border-white/25 px-1.5 sm:px-2">
            {percent !== undefined && percent !== 100 && <span>{percent}%</span>}
            {imageSize && <span>{imageSize}</span>}
          </span>
        )}
      </div>
    </div>
  )
}
