/* 站点插件：腾讯元宝（继承 SiteAdapter，只声明本站差异） */
'use strict';
class YuanbaoAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'yuanbao', name: '腾讯元宝', short: 'YB', hue: '#00c4b3',
      url: 'https://yuanbao.tencent.com/chat',
      // 能力声明：文本 + 识图 + 图片生成 + 联网 + 深度思考；无视频生成。
      caps: ['chat', 'vision', 'image', 'search', 'think'],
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

// 渲染适配：搜索/阅读过程行压成小 chip；元宝的嵌套 pre 与语言标签由通用底座处理。
registerReplyRenderAdapter('yuanbao', {
  processLine: /^(已搜索|搜索|阅读|浏览|查阅|参考)\s*\d*\s*个?(关键词|网页|页面|篇|资料|来源)/
});