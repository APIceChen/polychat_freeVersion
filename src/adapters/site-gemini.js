/* 站点插件：Gemini（继承 SiteAdapter，只声明本站差异） */
'use strict';
class GeminiAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'gemini', name: 'Gemini', short: 'GE', hue: '#4285f4',
      url: 'https://gemini.google.com/app',
      // 能力声明：文本 + 识图 + 图片生成 + 视频生成 + 联网 + 深度思考；整站需 Google 账号（视频生成另需更高套餐）。
      caps: ['chat', 'vision', 'image', 'video', 'search', 'think'],
      capsLoginAll: true,
      convRe: '\\/app\\/([0-9a-f]{12,})', convPath: '/app/',
      loginHosts: ['accounts.google', 'signin', 'login'],
      composer: ['rich-textarea div.ql-editor', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
      send: ['button.send-button', 'button[aria-label*="Send"]', 'button[aria-label*="发送"]'],
      stop: ['button[aria-label*="Stop"]', '.stop-icon'],
      response: ['message-content.model-response-text', 'model-response .markdown', 'message-content'],
      enterToSend: true
    };
  }
}
registerAdapter(GeminiAdapter);