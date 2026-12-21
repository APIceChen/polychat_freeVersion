/* 站点插件：豆包（继承 SiteAdapter，只声明本站差异） */
'use strict';
class DoubaoAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'doubao', name: '豆包', short: 'DB', hue: '#ff4d6d',
      url: 'https://www.doubao.com/chat/',
      // 能力声明：文本/识图可用；图片、视频生成需登录账号（游客模式站点会提示不支持并拦截）。
      caps: ['chat', 'vision', 'image', 'video', 'search', 'think'],
      capsLogin: ['image', 'video'],
      convRe: '\\/chat\\/([0-9]{6,})', convPath: '/chat/',
      loginHosts: ['login', 'signin', 'passport', 'auth'],
      // live 取证（2026-12-04 .tmp-db-post）：输入区已从 textarea.semi-input-textarea 迁移为
      // tiptap ProseMirror contenteditable（data-testid=chat_input_input 容器），且每轮回复后重挂根节点
      // → 基类 guestSend 填字前重查 + beforeinput 通道负责；textarea 选择器保留作旧版回退。
      composer: ['textarea.semi-input-textarea', 'div.tiptap.ProseMirror', '[data-testid="chat_input_input"] [contenteditable="true"]', 'textarea[placeholder]', 'textarea', 'div[contenteditable="true"]'],
      // 注意：不可用 [data-testid*="send"] 通配——会误命中用户消息气泡 DIV[data-testid=send_message]
      // （live 取证 .tmp-db-send），导致发送点击落空气泡、guestSend 接受判定假阳性。
      send: ['#flow-end-msg-send', 'button[data-testid="chat_input_send_button"]', '[data-testid="chat_input_send_button"]', 'button[class*="send"]'],
      stop: ['[data-testid="chat_input_stop_button"]', '[class*="stop"]'],
      // live 取证（2026-12-04）：receive_message 混入日期条+追问建议（193=正文141+日期10+建议40）；
      // message_content 只含正文块。思考预览与正文为同级兄弟节点、无稳定选择器可分，预览行保留（已知局限）。
      // 2026-12-11 实测：message_content 同时命中 send_message（justify-end），未限定时供给把用户气泡当回复；
      // 统一限定在 receive_message 内。
      // 只声明正文落点。头像、隐藏源码、SVG 样式堆在共用 slimReplyClone，不要在这里逐站再写一遍。
      response: ['[data-testid="receive_message"] [data-testid="message_content"]', '[data-testid="receive_message"] [data-testid="receive_message_text"]', '[data-testid="receive_message"] .flow-markdown-body', '[class*="receive"] [class*="markdown"]'],
      enterToSend: true
    };
  }
}
registerAdapter(DoubaoAdapter);

// 渲染适配：搜索/阅读过程行压成小 chip；其余结构交给通用底座。
registerReplyRenderAdapter('doubao', {
  processLine: /^(已搜索|搜索|阅读|浏览|查阅|参考)\s*\d*\s*个?(关键词|网页|页面|篇|资料|来源)/
});