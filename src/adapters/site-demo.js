/* 站点插件：本地演示站点（继承 SiteAdapter；回归测试唯一发送目标） */
'use strict';
class DemoAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'demo', name: '演示站点', short: '演', hue: '#f5b83d',
      url: 'assets/demo-site.html', local: true,
      // 能力声明：文本 + 识图（收图回执）+ 图片生成（本地模拟）；免登录。
      caps: ['chat', 'vision', 'image'],
      loginHosts: [],
      composer: ['textarea#chat-input'],
      send: ['#send-btn'],
      stop: ['#stop-btn'],
      response: ['.demo-reply'],
      enterToSend: true
    };
  }
}
registerAdapter(DemoAdapter);