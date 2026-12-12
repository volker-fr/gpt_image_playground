import { createErrorDialog } from './errorDialog'
import { t, translateMessage } from './i18n'

const SETTINGS_MESSAGES = new Map([
  ['自定义服务商配置无效', 'Invalid custom provider configuration'],
  ['JSON 格式无效', 'Invalid JSON'],
  ['JSON 根节点必须是对象', 'The top-level JSON value must be an object'],
  ['无法识别该 JSON。请粘贴自定义服务商配置。', 'Unrecognized JSON. Paste a custom provider configuration.'],
  ['customProviders 必须是数组', 'customProviders must be an array'],
  ['customProviders 数组中没有有效的服务商配置', 'customProviders contains no valid provider configurations'],
  ['profiles 必须是数组', 'profiles must be an array'],
  ['API 配置必须是对象', 'An API configuration must be an object'],
  ['JSON 包含 Markdown 链接，请粘贴纯文本', 'The JSON contains a Markdown link. Paste plain text instead'],
  ['apiMode 格式无效，应为 images 或 responses', 'apiMode must be images or responses'],
  ['自定义服务商尚未配置模型列表映射', 'This custom provider has no model list mapping'],
  ['模型列表分页映射需要同时填写 nextCursorPath 和 cursorParam', 'Model list pagination needs both nextCursorPath and cursorParam'],
  ['接口未返回有效的模型列表', 'The API returned an invalid model list'],
  ['未能从列表项中读取模型 ID，请检查模型列表映射的 idPath', 'Could not read the model ID. Check idPath in the model list mapping'],
  ['模型列表分页游标无效', 'Invalid model list pagination cursor'],
  ['模型列表分页游标重复', 'Duplicate model list pagination cursor'],
  ['请填写存储桶名称', 'Enter a bucket name'],
  ['存储桶名称不能包含斜杠', 'The bucket name cannot contain slashes'],
  ['请填写区域（如 auto、us-east-1）', 'Enter a region, such as auto or us-east-1'],
  ['请填写 Access Key ID', 'Enter the Access Key ID'],
  ['请填写 Secret Access Key', 'Enter the Secret Access Key'],
  ['同步目录前缀不能包含 . 或 ..', 'The sync folder prefix cannot contain . or ..'],
  ['请至少选择一项同步内容', 'Select at least one type of data to sync'],
  ['有任务正在进行，完成或停止后再导出。', 'Finish or stop running tasks before exporting.'],
  ['有任务正在进行，完成或停止后再导入', 'Finish or stop running tasks before importing'],
  ['有任务正在进行，完成或停止后再同步', 'Finish or stop running tasks before syncing'],
  ['有任务正在进行，已跳过启动自动同步', 'Skipped startup sync because tasks are running'],
  ['有任务正在进行，完成或停止后再清理云端图片', 'Finish or stop running tasks before cleaning up cloud images'],
  ['有任务正在进行，完成或停止后再清空云端数据', 'Finish or stop running tasks before clearing cloud data'],
  ['没有选择备份文件', 'No backup files selected'],
  ['单个 ZIP 不能超过 2 GB，请使用分卷备份', 'A ZIP cannot exceed 2 GB. Use a split backup.'],
  ['不能同时选择分卷备份和普通备份', 'Select either a split backup or a standard backup'],
  ['所选分卷不属于同一份备份，或有重复', 'The selected parts come from different backups or contain duplicates'],
  ['这份备份里没有配置', 'This backup contains no configurations'],
  ['生成的备份文件超过浏览器支持的大小，请重试。', 'The backup exceeds this browser’s file size limit. Try again.'],
  ['云端数据正在被另一台设备清空，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。', 'Another device is clearing cloud data. Try again after it finishes. If interrupted, the lock expires after 5 minutes.'],
  ['另一台设备正在清理云端图片，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。', 'Another device is cleaning up cloud images. Try again after it finishes. If interrupted, the lock expires after 5 minutes.'],
  ['另一台设备正在同步，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。', 'Another device is syncing. Try again after it finishes. If interrupted, the lock expires after 5 minutes.'],
  ['云端 meta.json 已损坏，无法解析。', 'The cloud meta.json file is corrupt and could not be read.'],
  ['云端 meta.json 格式无效。', 'The cloud meta.json file has an invalid format.'],
  ['云端同步数据版本高于当前应用，请升级应用后再同步。', 'The cloud data uses a newer format. Upgrade the app before syncing.'],
  ['已更新配置', 'Updated configuration'],
  ['已同步变更', 'Synced changes'],
  ['已是最新', 'Up to date'],
])

const SETTINGS_MESSAGE_PATTERNS: Array<[RegExp, string]> = [
  [/^自定义服务商的 id「(.+)」与内置服务商冲突，请修改自定义服务商 ID 及其引用，或直接使用对应的内置服务商$/u, 'Custom provider ID “$1” conflicts with a built-in provider. Rename the ID and its references, or use the built-in provider'],
  [/^自定义服务商的 id「(.+)」重复$/u, 'Duplicate custom provider ID “$1”'],
  [/^自定义服务商「(.+)」配置了 taskIdPath，但缺少 poll$/u, 'Custom provider “$1” has taskIdPath but is missing poll'],
  [/^API 配置「(.*)」引用了不存在的自定义服务商「(.*)」$/u, 'API configuration “$1” references unknown custom provider “$2”'],
  [/^API 配置引用了不存在的自定义服务商「(.*)」$/u, 'API configuration references unknown custom provider “$1”'],
  [/^API 配置(.*?)的 id「(.+)」重复$/u, 'Duplicate API configuration ID “$2”'],
  ...(['WebDAV 地址', 'S3 服务端点'] as const).flatMap((label): Array<[RegExp, string]> => {
    const english = label === 'WebDAV 地址' ? 'WebDAV URL' : 'S3 endpoint'
    return [
      [new RegExp(`^请填写${label}$`), `Enter the ${english}`],
      [new RegExp(`^${label}格式不正确$`), `The ${english} is invalid`],
      [new RegExp(`^${label}仅支持 http 或 https 协议$`), `The ${english} must use HTTP or HTTPS`],
      [new RegExp(`^${label}不要在地址中包含用户名或密码$`), `Remove the username and password from the ${english}`],
      [new RegExp(`^${label}不要包含查询参数或片段$`), `Remove the query or fragment from the ${english}`],
    ]
  }),
  [/^云端快照文件格式无效：(.+)$/u, 'Invalid cloud snapshot format: $1'],
  [/^云端增量文件格式无效：(.+)$/u, 'Invalid cloud change file format: $1'],
  [/^备份中的配置「(.+)」与当前预置配置目标不一致$/u, 'Backup configuration “$1” uses a different target from the current preset'],
  [/^云端配置「(.+)」的服务商或接口地址与当前部署锁定的预置配置不一致，无法覆盖$/u, 'Cloud configuration “$1” cannot overwrite the locked preset because its provider or API URL differs'],
  [/^ZIP 中缺少 (.+)$/u, 'ZIP is missing $1'],
  [/^分卷不全，请一次选择全部 (\d+) 个 ZIP$/u, 'The backup is incomplete. Select all $1 ZIP files at once.'],
  [/^上传 (\d+) 个任务$/u, 'Uploaded $1 tasks'],
  [/^拉取 (\d+) 个任务$/u, 'Fetched $1 tasks'],
  [/^上传 (\d+) 张图片$/u, 'Uploaded $1 images'],
  [/^下载 (\d+) 张图片$/u, 'Downloaded $1 images'],
]

export function translateSettingsMessage(message: string) {
  const direct = SETTINGS_MESSAGES.get(message)
  if (direct) return t(message, direct)

  const source = message.replace(/[.。]$/, '')
  const punctuation = source === message ? '' : '.'
  const english = SETTINGS_MESSAGES.get(source) ?? SETTINGS_MESSAGES.get(`${source}。`)
  if (english) return t(message, /[.!?]$/.test(english) ? english : english + punctuation)

  for (const [pattern, replacement] of SETTINGS_MESSAGE_PATTERNS) {
    if (pattern.test(source)) {
      const translated = source.replace(pattern, replacement)
      return t(message, /[.!?]$/.test(translated) ? translated : translated + punctuation)
    }
  }

  return translateMessage(message)
}

export function translateSyncSummary(summary: string) {
  return summary.split('，').map(translateSettingsMessage).join(t('，', ', '))
}

export function createSettingsErrorDialog(title: string, error: unknown) {
  const dialog = createErrorDialog(title, error)
  return { ...dialog, message: translateSettingsMessage(dialog.message) }
}
