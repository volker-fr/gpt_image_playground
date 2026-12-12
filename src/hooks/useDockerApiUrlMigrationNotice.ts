import { useEffect } from 'react'
import { useStore } from '../store'
import { readRuntimeEnv } from '../lib/runtimeEnv'
import { t } from '../lib/i18n'

const NOTICE_KEY = 'docker-api-url-migration-notice-v1'

export function useDockerApiUrlMigrationNotice() {
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)

  useEffect(() => {
    if (readRuntimeEnv(import.meta.env.VITE_DOCKER_DEPLOYMENT) !== 'true') return
    if (readRuntimeEnv(import.meta.env.VITE_DOCKER_LEGACY_API_URL_USED) !== 'true') return
    if (localStorage.getItem(NOTICE_KEY) === 'true') return

    const dismiss = () => {
      localStorage.setItem(NOTICE_KEY, 'true')
    }

    setConfirmDialog({
      title: t('Docker 部署配置变更', 'Docker configuration update'),
      message: t(
        '当前版本已将 Docker 环境变量 `API_URL` 拆分为 `DEFAULT_API_URL` 和 `API_PROXY_URL`。\n\n`DEFAULT_API_URL` 只用于前端设置中的默认 API 地址；`API_PROXY_URL` 只用于容器内 Nginx 的 API 代理转发目标。\n\n为避免升级后立即失效，旧的 `API_URL` 会自动同时作为两个新变量的兜底值。建议后续更新 docker run 或 docker-compose 配置，显式使用新变量。',
        'Docker now uses separate `DEFAULT_API_URL` and `API_PROXY_URL` variables.\n\n`DEFAULT_API_URL` sets the API URL shown in Settings. `API_PROXY_URL` sets the target for the container’s Nginx API proxy.\n\nThe old `API_URL` setting still provides a fallback for both. Set the new variables explicitly in your Docker command or Compose file.',
      ),
      confirmText: t('我知道了', 'Got it'),
      showCancel: false,
      icon: 'info',
      minConfirmDelayMs: 3000,
      action: dismiss,
      cancelAction: dismiss,
    })
  }, [setConfirmDialog])
}
