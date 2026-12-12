// 应用通过地址参数传递颜色模式和语言
const params = new URLSearchParams(location.search)
const theme = params.get('theme')
if (theme) document.documentElement.dataset.theme = theme
if (params.get('lang') === 'en') {
  document.documentElement.lang = 'en'
  document.title = 'Gemini, Grok, and Seedream'
  document.querySelector('main').setAttribute('aria-label', document.title)
}
