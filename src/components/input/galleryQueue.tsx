import { t } from '../../lib/i18n'
import { isPrivacyHiddenTask } from '../../lib/privacyMode'
import { stripImageMentionMarkers } from '../../lib/promptImageMentions'
import { isRunningGalleryTask, useStore } from '../../store'

export default function GalleryQueue() {
  const jobs = useStore((s) => s.galleryQueue)
  const tasks = useStore((s) => s.tasks)
  const privacyMode = useStore((s) => s.privacyMode)
  const privacyModeEpoch = useStore((s) => s.privacyModeEpoch)
  const visible = privacyMode ? jobs.filter((job) => job.privacyModeEpoch === privacyModeEpoch) : jobs
  const running = jobs.some((job) => job.running) ? [] : tasks
    .filter((task) => isRunningGalleryTask(task) && !isPrivacyHiddenTask(privacyMode, task))
    .map((task) => ({ id: task.id, prompt: task.prompt, model: task.apiModel, promptCount: 1, running: true }))
  const rows = [...running, ...visible]
  if (!rows.length) return null

  return (
    <section aria-label={t('galleryQueue.jobQueue')} className="mb-2 rounded-2xl border border-line bg-popover px-3 py-2 text-xs shadow-sm">
      <h2 className="font-semibold text-fg">{t('galleryQueue.jobQueue')}</h2>
      <ol aria-live="polite" className="custom-scrollbar mt-1 max-h-[min(8rem,22vh)] space-y-1 overflow-y-auto">
        {rows.map((job) => (
          <li key={job.id} className="flex items-center gap-2">
            <span className={job.running ? 'shrink-0 font-medium text-tone-blue' : 'shrink-0 text-fg-muted'}>
              {job.running ? t('galleryQueue.running') : t('galleryQueue.waiting')}
            </span>
            <span className="min-w-0 flex-1 truncate text-fg-body">{stripImageMentionMarkers(job.prompt)}</span>
            {job.promptCount > 1 && <span className="shrink-0 text-fg-muted">{t('galleryQueue.batchPrompts', { promptCount: job.promptCount })}</span>}
            <span className="hidden max-w-[30%] truncate text-fg-muted sm:block">{job.model}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}
