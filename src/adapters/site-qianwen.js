/* 站点插件：通义千问（继承 SiteAdapter，只声明本站差异）
 * live 取证（2026-12-04，test-external/probe-qw-db / .tmp-qw-*）：
 *   - 真实_host 为 www.qianwen.com（tongyi.com/qianwen 仅重定向）；会话 URL = /chat/<32hex>。
 *   - 侧栏历史为 SPA 虚拟列表 div[data-session-id][data-session-switch-target=normal]，无 <a href>
 *     → 基类 guestHistory/guestConvInfo 的 data-session-id 属性族负责读取。
 *   - 回复粒度：answerItem 容器 innerText 混入「已完成深度思考…」思考文本，故 response 取 markdown 级
 *     （末节点实测=完整回复 qk-markdown-complete）；不采用容器级选择器。
 */
'use strict';
class QianwenAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'qianwen', name: '通义千问', short: 'QW', hue: '#a855f7',
      url: 'https://www.qianwen.com/',
      // 能力声明：文本 + 识图 + 图片生成 + 联网 + 深度思考；视频生成走独立的通义万相，不计入本站。
      caps: ['chat', 'vision', 'image', 'search', 'think'],
      convRe: '\\/(?:chat|session)\\/([0-9a-zA-Z_-]{8,})', convPath: '/chat/',
      loginHosts: ['login', 'signin', 'passport', 'auth', 'account.aliyun'],
      composer: ['textarea[placeholder]', 'div[contenteditable="true"]', 'textarea'],
      // live 取证（.tmp-qw-send）：无 textarea；输入区=div[contenteditable=true]（Tailwind 类名），
      // 发送按钮=button[aria-label="发送消息"]（类名不含 send）；合成 Enter 被编辑器忽略 → enterToSend=false 直点按钮。
      send: ['button[aria-label="发送消息"]', 'button[aria-label*="发送"]', '[class*="sendBtn"]', '[class*="send-btn"]', 'button[class*="send"]'],
      stop: ['button[aria-label*="停止"]', '[class*="stop"]', '[class*="pause"]'],
      thinking: ['[class*="think" i]', '[class*="reasoning" i]', '[class*="thought" i]'],
      response: ['[class*="answerItem"] [class*="markdown"]', '[class*="answer"] [class*="markdown"]', '.tongyi-markdown', '[class*="markdown"]'],
      enterToSend: false
    };
  }
}
registerAdapter(QianwenAdapter);