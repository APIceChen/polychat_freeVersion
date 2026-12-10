/* 站点插件：Claude（继承 SiteAdapter，只声明本站差异） */
'use strict';
class ClaudeAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'claude', name: 'Claude', short: 'CL', hue: '#d97757',
      url: 'https://claude.ai/new',
      // 能力声明：文本 + 识图 + 联网 + 深度思考；无图片/视频生成；整站需登录账号。
      caps: ['chat', 'vision', 'search', 'think'],
      capsLoginAll: true,
      convRe: '\\/chat\\/([0-9a-f]{8}-[0-9a-f-]{27,})', convPath: '/chat/',
      loginHosts: ['login', 'signin', 'auth'],
      composer: ['div[contenteditable="true"]', 'textarea'],
      send: ['button[aria-label="Send Message"]', 'button[aria-label="Send message"]', 'button[aria-label*="Send"]'],
      stop: ['button[aria-label*="Stop"]', 'button[aria-label*="stop"]'],
      response: ['.font-claude-message', '[data-is-streaming]', 'div[class*="claude-response"]', '[class*="font-claude"]'],
      enterToSend: true
    };
  }
}
registerAdapter(ClaudeAdapter);