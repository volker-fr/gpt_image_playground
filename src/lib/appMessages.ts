import { translateImageMessage } from './imageMessages'

// 翻译程序生成的错误和状态文案，保留原始响应和已保存的任务记录。
const messages = new Map([
  ['已停止生成。', 'Generation stopped.'],
  ['接口返回的提示词已被改写', 'The API returned a revised prompt'],
  ['接口没有返回官方 API 会返回的部分信息', 'The provider omitted some response details normally returned by the official API'],
  ['请求中断', 'Request interrupted'],
  ['任务请求超时', 'The request timed out'],
  ['请输入提示词', 'Enter a prompt'],
  ['输入图片已不存在', 'An input image is missing'],
  ['遮罩图片已不存在', 'The mask image is missing'],
  ['遮罩底图已不存在', 'The mask’s reference image is missing'],
  ['遮罩或底图已不存在，无法编辑此消息', 'This message cannot be edited because its mask or reference image is missing.'],
  ['混合 Agent 模式需要选择支持 Responses API、Google 或 New API 的文本模型配置。', 'Hybrid Agent mode requires a text model configuration that supports the Responses API, Google, or New API.'],
  ['原生 Agent 模式需要使用支持 Responses API 的文本模型配置，或在「设置 → Agent 配置」中切换为「混合」模式。', 'Native Agent mode requires a text model configuration that supports the Responses API. You can switch to Hybrid mode in Settings → Agent.'],
  ['当前配置为 Images API，混合模式仅支持 Gemini 文本模型。', 'Hybrid mode only supports Gemini text models with an Images API profile.'],
  ['原生 Agent 模式仅支持 Responses API 文本模型，请切换为 Responses API 文本模型，或将 Agent 模式设为「混合」。', 'Native Agent mode requires a Responses API text model. Choose one or switch Agent mode to Hybrid.'],
  ['图像模型 API 配置不存在，请在「设置 → Agent 配置」中选择可用的图像模型配置。', 'The image model API configuration is missing. Select an image model configuration in Settings → Agent.'],
  ['标注图片已不存在', 'The annotated image is missing'],
  ['流式接口未返回最终图片数据', 'The streaming API returned no final image data'],
  ['流式接口未返回可用图片数据', 'The streaming API returned no usable image data'],
  ['图像接口返回格式无效', 'The image API returned an invalid response format'],

  ['接口未返回图片数据', 'The API returned no image data'],
  ['接口没有返回图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。', 'The API returned no images. Check the raw response for its data structure. If you use a relay or compatible API, try a custom provider configuration.'],
  ['接口没有返回可识别的图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。', 'The API returned no recognizable images. Check the raw response for its data structure. If you use a relay or compatible API, try a custom provider configuration.'],
  ['fal.ai 未返回可用图片数据', 'fal.ai returned no usable image data'],
  ['异步任务失败', 'Asynchronous task failed'],
  ['请求已停止', 'Request stopped'],
  ['正在读取网页', 'Reading web page'],
  ['正在查找内容', 'Searching page content'],
  ['正在搜索网页', 'Searching the web'],
  ['搜索失败', 'Search failed'],
  ['完成搜索', 'Search complete'],
  ['正在填写并发图像生成参数', 'Preparing parameters for concurrent image generation'],
  ['已停止填写并发图像生成参数', 'Image generation setup stopped'],
  ['已中断填写并发图像生成参数', 'Image generation setup interrupted'],
  ['已停止读取网页', 'Page reading stopped'],
  ['已中断读取网页', 'Page reading interrupted'],
  ['已停止查找内容', 'Page search stopped'],
  ['已中断查找内容', 'Page search interrupted'],
  ['已停止搜索网页', 'Web search stopped'],
  ['已中断搜索网页', 'Web search interrupted'],
  ['接口未返回有效的模型列表', 'The API returned no valid model list'],
  ['接口没有返回可识别的图片数据，请查看原始响应内容确认接口实际返回的数据结构，并根据 API 文档调整「自定义服务商」配置中的结果提取路径。', 'The API returned no recognizable images. Check the raw response and use the API documentation to update the result path in your custom provider settings.'],
  ['图片链接返回了空内容。', 'The image link returned an empty response.'],
  ['图片链接返回了 HTML 页面。', 'The image link returned an HTML page.'],
  ['图片链接下载失败（网络不可用）。', 'Could not download the image: the network is unavailable.'],
  ['图片链接下载失败（可能因链接过期或网络异常）。', 'Could not download the image. The link may have expired, or there may be a network problem.'],
  ['图片链接下载失败（可能因跨域限制、链接过期或网络异常）。', 'Could not download the image. Possible causes include CORS restrictions, an expired link, or a network problem.'],
  ['缺少名称', 'Name is required'],
  ['缺少 API URL', 'API URL is required'],
  ['缺少 API Key', 'API key is required'],
  ['缺少模型 ID', 'Model ID is required'],
  ['请先填写 API URL', 'Enter an API URL first'],
  ['当前浏览器不支持 Canvas', 'This browser does not support Canvas'],
  ['当前浏览器不支持图像剪贴板写入', 'This browser does not support copying images to the clipboard'],
  ['遮罩尺寸与遮罩主图不一致，请重新绘制遮罩', 'The mask dimensions do not match the reference image. Redraw the mask.'],
  ['遮罩主图已不存在，请重新选择遮罩区域', 'The mask’s reference image is missing. Select the mask region again.'],
  ['请先涂抹需要编辑的区域', 'Paint the area you want to edit first'],
  ['准备中', 'Preparing'],
  ['统计图片', 'Counting images'],
  ['选择保存位置', 'Choosing a save location'],
  ['读取图片', 'Reading images'],
  ['打包', 'Packaging'],
  ['保存文件', 'Saving files'],
  ['解析备份', 'Reading backup metadata'],
  ['读取备份', 'Reading backup'],
  ['写入图片和缩略图', 'Saving images and thumbnails'],
  ['写入任务和会话', 'Saving tasks and conversations'],
  ['上传图片', 'Uploading images'],
  ['下载图片', 'Downloading images'],
  ['连接同步服务器', 'Connecting to the sync server'],
  ['检查云端更新', 'Checking for remote updates'],
  ['对比本地与云端变更', 'Comparing local and remote changes'],
  ['上传变更记录', 'Uploading changes'],
  ['应用到本地数据', 'Applying changes locally'],
  ['清理云端未引用图片', 'Cleaning up unused remote images'],
  ['整理云端记录', 'Organizing remote records'],
  ['检查云端版本', 'Checking remote version'],
  ['扫描云端记录', 'Scanning remote records'],
  ['列出云端图片文件', 'Listing remote images'],
  ['检查云端同步目录', 'Checking remote sync directory'],
  ['列出云端数据文件', 'Listing remote data files'],
  ['清空云端数据', 'Clearing remote data'],
])

const appendedHints = new Map([
  [' 可点链接按钮复制结果链接，或尝试开启「返回 Base64 图片数据」避免此问题。', ' Use the link button to copy the image URL, or enable “Return Base64 image data” to avoid this problem.'],
  ['提示：当前使用的 API 可能未正确转发图像生成工具，请尝试更换支持该工具的接口或模型。', 'The API may be dropping the image generation tool. Try an endpoint or model that supports it.'],
  ['提示：当前使用的 API 可能不支持流式传输，请尝试关闭「流式传输」功能。', 'The API may not support streaming. Try turning off Streaming.'],
  ['提示：API 返回了无法解析的流式数据格式，请尝试关闭「流式传输」功能。', 'The API returned an unreadable streaming response. Try turning off Streaming.'],
  ['提示：当前使用的 API 不支持为该模型使用原生透明背景，请将「透明背景实现方式」切换为「本地后处理」。', 'The API does not support native transparency for this model. Switch Transparency method to Local post-processing.'],
  ['也可尝试打开「流式传输」，并提高「请求中间步骤图像数」来维持连接。', ' Try enabling Streaming and increasing the number of intermediate images to keep the connection open.'],
  ['官方流式接口不发送心跳，当前「请求中间步骤图像数」为 0，连接可能因无数据传输而断开。建议提高到 2 或 3。', ' The official streaming API sends no heartbeat. Set the number of intermediate images to 2 or 3 to keep the connection open.'],
  ['也可尝试提高「请求中间步骤图像数」来维持连接，避免长时间无数据传输导致断开。', ' Try increasing the number of intermediate images to keep the connection open.'],
  ['提示：请求立即失败，请检查 API 代理服务是否正常运行。', 'The request failed immediately. Check that the API proxy is running.'],
  ['提示：请求等待约 60 秒后被断开，这通常是 Nginx 等反向代理的默认超时，而非接口本身报错。可调大代理的超时时间（如 proxy_read_timeout），或降低图片尺寸/质量后重试。', 'The request disconnected after about 60 seconds, likely due to a reverse proxy timeout. Increase the proxy timeout (for example, proxy_read_timeout), or retry with a smaller image or lower quality.'],
  ['提示：请求等待约 120 秒后被断开，这通常是 Cloudflare 等 CDN/网关的超时限制，而非接口本身报错。如果使用 Cloudflare，可考虑升级套餐或使用不经过 CDN 的直连地址。', 'The request disconnected after about 120 seconds, likely due to a CDN or gateway timeout. With Cloudflare, consider a plan with a higher limit or connect directly.'],
  ['提示：请求等待较长时间后被断开，通常是反向代理或网关的超时限制，而非接口本身报错。可检查代理超时设置，或降低图片尺寸/质量后重试。', 'The connection dropped after a long wait. Check the reverse proxy or gateway timeout, or retry with a smaller image or lower quality.'],
])

const patterns: Array<[RegExp, string]> = [
  [/^第 (\d+) 张参考图已不存在，无法编辑此消息$/, 'This message cannot be edited because reference image $1 is missing.'],
  [/^「([\s\S]+)」当前使用图像模型。请选择文本模型，或在「设置 → API 配置」中添加文本模型。$/, '“$1” uses an image model. Select a text model or add one in Settings → API.'],
  [/^「([\s\S]+)」当前使用文本模型，无法用于生成图像。请选择图像模型，或在「设置 → API 配置」中添加图像模型。$/, '“$1” uses a text model and cannot generate images. Select an image model or add one in Settings → API.'],
  [/^请求超时：超过 ([\d.]+) 秒仍未完成，请稍后重试或提高超时时间。$/, 'The request timed out after $1 seconds. Try again later or increase the timeout.'],
  [/^图片 URL 下载失败：HTTP (\d+)$/, 'Could not download the image URL: HTTP $1'],
  [/^与 fal\.ai 的连接已断开，之后会继续查询任务结果。$/, 'Connection to fal.ai was lost. The app will keep checking for results.'],
  [/^与自定义异步任务的连接已断开，之后会继续查询任务结果。$/, 'Connection to the custom asynchronous job was lost. The app will keep checking for results.'],
]

const validationPrefixes = new Map([
  ['文本模型不受支持：', 'Unsupported text model: '],
  ['图像模型不受支持：', 'Unsupported image model: '],
  ['文本模型 API 配置不完整：', 'Incomplete text model API configuration: '],
  ['图像模型 API 配置不完整：', 'Incomplete image model API configuration: '],
])

const networkHintPattern = /^提示：请求立即失败，可能原因：\n· API 服务器不可达或地址有误，请检查 API URL 是否正确、服务是否正常运行(?:\n· API 不支持 (Responses API|Image API))?(\n· 接口不支持浏览器跨域请求，可使用 Docker 部署版或本地运行版并配置 API 代理解决)?$/

export function translateAppMessage(message: string): string {
  const exact = messages.get(message)
  if (exact) return exact

  for (const [zh, en] of appendedHints) {
    if (message.endsWith(zh)) return translateAppMessage(message.slice(0, -zh.length)) + en
  }

  const networkHintStart = message.lastIndexOf('\n提示：请求立即失败，可能原因：')
  if (networkHintStart >= 0) {
    return message.slice(0, networkHintStart + 1) + translateAppMessage(message.slice(networkHintStart + 1))
  }
  const networkHint = message.match(networkHintPattern)
  if (networkHint) {
    const [, unsupportedApi, cors] = networkHint
    return 'The request failed immediately. Possible causes:\n• The API server is unreachable. Check the API URL and make sure the server is running.'
      + (unsupportedApi ? '\n• The provider does not support the ' + unsupportedApi + '.' : '')
      + (cors ? '\n• The API does not allow cross-origin requests. Configure the API proxy in a Docker or local deployment.' : '')
  }

  for (const [zh, en] of validationPrefixes) {
    if (message.startsWith(zh)) return en + translateImageMessage(translateAppMessage(message.slice(zh.length)))
  }

  for (const [pattern, replacement] of patterns) {
    if (pattern.test(message)) return message.replace(pattern, replacement)
  }
  return message
}
