/* 站点插件：Kimi（继承 SiteAdapter，只声明本站差异） */
'use strict';
class KimiAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'kimi', name: 'Kimi', short: 'KM', hue: '#7c5cff',
      url: 'https://www.kimi.com/',
      // 能力声明：文本 + 识图 + 联网 + 深度思考；无图片/视频生成。
      caps: ['chat', 'vision', 'search', 'think'],
      convRe: '\\/chat\\/(?:s\\/)?([0-9a-f]{8}-[0-9a-f-]{27,})', convPath: '/chat/',
      loginHosts: ['login', 'signin', 'passport', 'auth'],
      composer: ['div.chat-input-editor', 'div[contenteditable="true"]', 'textarea'],
      send: ['div.send-button-container', 'button[class*="send"]', '[class*="send-btn"]'],
      stop: ['[class*="stop"]', '[class*="loading"] svg'],
      thinking: ['.thinking-container', '[class*="process-flow"]'],
      response: ['.segment-assistant .markdown-container', '.markdown-container', '.segment-assistant'],
      enterToSend: true
    };
  }
}
registerAdapter(KimiAdapter);