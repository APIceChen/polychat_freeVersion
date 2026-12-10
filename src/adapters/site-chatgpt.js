/* 站点插件：ChatGPT（继承 SiteAdapter，只声明本站差异） */
'use strict';
class ChatGPTAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'chatgpt', name: 'ChatGPT', short: 'GP', hue: '#10a37f',
      url: 'https://chatgpt.com/',
      // 能力声明：文本 + 识图 + 图片生成 + 联网 + 深度思考；整站需登录 OpenAI 账号。
      caps: ['chat', 'vision', 'image', 'search', 'think'],
      capsLoginAll: true,
      convRe: '\\/c\\/([0-9a-f]{8}-[0-9a-f-]{27,})', convPath: '/c/',
      loginHosts: ['auth.openai', 'auth0', 'login', 'signin'],
      composer: ['#prompt-textarea', 'div[contenteditable="true"]', 'textarea'],
      send: ['button[data-testid="send-button"]', 'button[aria-label*="Send"]', 'button[aria-label*="发送"]'],
      stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop"]'],
      response: ['[data-message-author-role="assistant"]'],
      enterToSend: true
    };
  }
}
registerAdapter(ChatGPTAdapter);