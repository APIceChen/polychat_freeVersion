/* 站点插件：Gemini（继承 SiteAdapter，只声明本站差异） */
'use strict';
class GeminiAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'gemini', name: 'Gemini', short: 'GE', hue: '#4285f4',
      url: 'https://gemini.google.com/app',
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