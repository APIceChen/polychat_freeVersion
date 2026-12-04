/* 站点插件：腾讯元宝（继承 SiteAdapter，只声明本站差异） */
'use strict';
class YuanbaoAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'yuanbao', name: '腾讯元宝', short: 'YB', hue: '#00c4b3',
      url: 'https://yuanbao.tencent.com/chat',
      convRe: '\\/chat\\/[^/]+\\/([0-9a-zA-Z_-]{6,})', convPath: '',
      loginHosts: ['login', 'signin', 'passport', 'auth'],
      composer: ['div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
      send: ['#yuanbao-send-btn', '[class*="send-btn"]', 'button[class*="send"]'],
      stop: ['[class*="stop"]', '[class*="loading-btn"]'],
      response: ['.agent-chat__speech-text', '[class*="hunyuan"] [class*="common-markdown"]:not([class*="common-markdown__"])', '[class*="bot"] [class*="markdown"]:not([class*="__"])', '.markdown-body', '[class*="reasoner__text"] [class*="common-markdown"]:not([class*="common-markdown__"])', '[class*="speech-text"] [class*="common-markdown"]:not([class*="common-markdown__"]):not([class*="reasoner__think"] *)'],
      enterToSend: false
    };
  }
}
registerAdapter(YuanbaoAdapter);