/* 聚言 PolyChat — Harness 单 Agent 任务运行器
 * 统一直连回复与工具循环的提示词、回复沉降、停止与结果契约；外层编排器通过它执行单个 Task。
 * classic script：依赖 harness.js 的内核函数，加载顺序见 index.html。 */
'use strict';
let hxRunnerSeq = 0;
class HxRunner {
  constructor(opts) {
    const o = opts || {};
    this.provider = o.provider;
    this.pid = o.pid || (o.provider && o.provider.id) || '';
    this.goal = String(o.goal || '');
    this.control = o.control || {};
    this.hooks = o.hooks || {};
    this.roundPrefix = o.roundPrefix || 'hxr';
  }
  _stopped() { return !!(this.control.isStopped && this.control.isStopped()); }
  _stopError() { const e = new Error('STOPPED'); e.stopped = true; return e; }
  _active(round) { if (typeof this.control.onActive === 'function') this.control.onActive(round, this.pid); }
  _inactive(round) { if (typeof this.control.onInactive === 'function') this.control.onInactive(round.id); }
  _clean(text) { return hxCleanFinal(hxDropPromptEcho(hxStripWidget(String(text || '')), this.goal)); }
  _newRound(id, prompt) {
    return { id, ts: Date.now(), prompt, transient: true, replies: { [this.pid]: { status: 'queued', text: '' } } };
  }
  _nextRoundId() { return this.roundPrefix + '-' + Date.now().toString(36) + '-' + (++hxRunnerSeq).toString(36); }
  /* 既有 round/pid 进入 Harness 循环：聚合回复卡与 Agent 工作台共用；支持断点续跑。 */
  static async driveRound(round, pid, resume) {
    try {
      await hxDrive(round, pid, !!resume);
    } catch (e) {
      const steps = (round && round.hx && round.hx[pid]) || [];
      const stopped = (typeof hxStopped !== 'undefined' && round && hxStopped.has(round.id)) || (e && e.stopped) || String(e && e.message) === 'STOPPED' || String(e && e.message || '').includes('请求已取消');
      return {
        ok: false, status: stopped ? 'stopped' : 'failed', loopStatus: stopped ? 'stop' : 'error', stopped,
        steps, finalStep: null, text: '', error: (e && e.message) || String(e),
        source: '', finishSignal: '', complete: false, cutKind: ''
      };
    }
    const steps = (round && round.hx && round.hx[pid]) || [];
    const last = steps[steps.length - 1] || null;
    const rep = (round && round.replies && round.replies[pid]) || {};
    if (!steps.length && rep.status && rep.status !== 'done') {
      return {
        ok: false, status: 'failed', loopStatus: 'error', stopped: false, steps, finalStep: null,
        text: rep.text || '', error: rep.error || '回复未完成',
        source: rep.source || '', finishSignal: rep.finishSignal || '', complete: false, cutKind: rep.cutKind || ''
      };
    }
    const loopStatus = last ? last.k : 'idle';
    const fin = steps.slice().reverse().find((s) => s && s.k === 'final') || null;
    const stopped = loopStatus === 'stop' || (typeof hxStopped !== 'undefined' && round && hxStopped.has(round.id));
    const error = loopStatus === 'error' ? ((last && last.text) || 'Harness 循环失败') : '';
    const ok = !error && (loopStatus === 'final' || loopStatus === 'plain');
    return {
      ok, status: error ? 'failed' : (stopped ? 'stopped' : 'done'), loopStatus, stopped,
      steps, finalStep: fin, text: fin ? fin.text : (rep.text || ''), error,
      source: (fin && fin.source) || rep.source || 'dom',
      finishSignal: (fin && fin.finishSignal) || rep.finishSignal || '',
      complete: fin ? fin.complete !== false : rep.complete !== false,
      cutKind: (fin && fin.cutKind) || rep.cutKind || ''
    };
  }
  static wait(round) {
    return Promise.all(Object.keys(round.replies || {}).map((pid) => HxRunner.driveRound(round, pid)));
  }
  /* 聚合首轮发送：统一静默标记、失败重绘与发送后处理（Harness 与非 Harness 共用）。 */
  static async sendRound(round, p, payload, timeoutMs, opts) {
    const o = opts || {};
    const pid = (p && p.id) || o.pid || '';
    const qkey = round.id + ':' + pid;
    if (o.quiet) hxQuiet.add(qkey);
    try {
      await runProvider(p, round, payload, timeoutMs);
      if (typeof o.after === 'function') await o.after();
    } finally {
      if (o.quiet) {
        hxQuiet.delete(qkey);
        const rep = round.replies && round.replies[pid];
        if ((!rep || rep.status !== 'done') && typeof updateReplyCard === 'function') updateReplyCard(round, pid);
      }
    }
  }
  async driveRound(round, pid, resume) { return HxRunner.driveRound(round, pid == null ? this.pid : pid, resume); }
  /* 既有 round 的可选首轮发送 + Harness 循环（Agent 工作台）：保持 round 自带 hxView/hxPolicy。 */
  async runRound(round, opts) {
    const o = opts || {};
    const pid = o.pid || this.pid;
    const p = this.provider;
    this._active(round);
    try {
      if (o.initialText != null) {
        if (this._stopped()) throw this._stopError();
        if (hxLiveSite(p) && typeof paceWait === 'function') await paceWait(pid);
        if (this._stopped()) throw this._stopError();
        await runProvider(p, round, { text: o.initialText, files: [] }, o.timeoutMs || 180000);
        const rep = round.replies[pid];
        if (this._stopped() || round.aborted) throw this._stopError();
        if (!rep || rep.status !== 'done') {
          const err = new Error((rep && rep.error) || (p.name + ' 首轮发送失败'));
          err.initialSend = true;
          throw err;
        }
      }
      return await HxRunner.driveRound(round, pid, !!o.resume);
    } catch (e) {
      const stopped = this._stopped() || (e && e.stopped) || String(e && e.message) === 'STOPPED' || String(e && e.message || '').includes('请求已取消');
      return {
        ok: false, status: stopped ? 'stopped' : 'failed', loopStatus: stopped ? 'stop' : 'error', stopped,
        initialFailed: !!(e && e.initialSend), steps: (round.hx && round.hx[pid]) || [],
        text: (round.replies && round.replies[pid] && round.replies[pid].text) || '',
        error: (e && e.message) || String(e)
      };
    } finally {
      this._inactive(round);
    }
  }
  async _present(clean) {
    try {
      const fn = typeof this.hooks.present === 'function'
        ? this.hooks.present
        : ((txt) => hxDeepseekPresent(txt, this.pid));
      const shown = await fn(clean);
      if (shown && shown.text) return shown.text;
    } catch (_) {}
    return clean;
  }
  /* 真实站点 DOM 回复的沉降复抓：排除流式平台期假稳定，拿到后续正文。 */
  async _settleDirect(rep, clean) {
    const p = this.provider;
    if (!hxLiveSite(p) || (rep.source === 'sse' && rep.complete)) return clean;
    const rt = RT[this.pid];
    if (!rt || !rt.wv) return clean;
    let text = clean, same = 0;
    for (let i = 0; i < 24; i++) {
      if (this._stopped()) throw this._stopError();
      await sleep(1000);
      let s;
      try { s = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000); } catch (_) { break; }
      if (!s || !s.text) continue;
      const next = this._clean(s.text);
      if (!next) continue;
      if (next === text) same++; else { same = 0; text = next; }
      const open = hxStillWorking(text) || !!hxCutKind(text);
      const need = (s.generating || open || rep.complete === false || rep.cutKind) ? 6 : 3;
      if (same >= need && !s.generating && !open) break;
      if (same >= 12) break;
    }
    return text;
  }
  async _runDirectOnce(prompt, timeoutMs) {
    const p = this.provider;
    const round = this._newRound(this._nextRoundId(), prompt);
    this._active(round);
    try {
      if (hxLiveSite(p) && typeof paceWait === 'function') await paceWait(this.pid);
      if (this._stopped()) throw this._stopError();
      const t0 = Date.now();
      await runProvider(p, round, { text: prompt, files: [] }, timeoutMs);
      const rep = round.replies[this.pid];
      if (this._stopped() || round.aborted) throw this._stopError();
      if (!rep || rep.status !== 'done') throw new Error((rep && rep.error) || (p.name + ' 回复失败'));
      let clean = this._clean(rep.text);
      if (!clean) throw new Error(p.name + ' 返回为空');
      clean = await this._settleDirect(rep, clean);
      clean = this._clean(clean);
      if (!clean) throw new Error(p.name + ' 返回为空');
      const cut = typeof hxCutKind === 'function' ? hxCutKind(clean) : '';
      const timedOut = rep.finishSignal === 'timeout';
      const sseCut = rep.source === 'sse' && rep.complete === false;
      clean = await this._present(clean);
      return {
        ok: true, status: 'done', text: clean, ms: Date.now() - t0,
        source: rep.source || 'dom', finishSignal: rep.finishSignal || '',
        complete: !timedOut && !cut && !sseCut, cutKind: cut
      };
    } finally {
      this._inactive(round);
    }
  }
  async _runDirect(prompt, timeoutMs) {
    const first = await this._runDirectOnce(prompt, timeoutMs);
    if (!first || !first.ok || this._stopped() || !hxLiveSite(this.provider)) return first;
    const why = first.cutKind || (first.complete === false ? 'incomplete' : '');
    if (!why || !String(first.text || '').trim()) return first;
    const next = await this._runDirectOnce(hxContinuationMsg(first.text, why), timeoutMs);
    if (!next || !next.ok) return first;
    const merged = hxJoinContinuation(first.text, next.text);
    if (!merged || merged.length <= String(first.text || '').length) return first;
    const cut = typeof hxCutKind === 'function' ? hxCutKind(merged) : '';
    return {
      ...next,
      text: merged,
      ms: (first.ms || 0) + (next.ms || 0),
      source: next.source || first.source,
      finishSignal: next.finishSignal || first.finishSignal,
      complete: next.complete !== false && !cut,
      cutKind: cut,
      repairKind: why,
      repairAdded: Math.max(0, merged.length - String(first.text || '').length)
    };
  }
  async _runTools(prompt, timeoutMs, toolSteps) {
    const p = this.provider;
    const hxMsg = hxProtocol(prompt, '', '', toolSteps, 1);
    const round = {
      id: this._nextRoundId(), ts: Date.now(), prompt, transient: true, multiAgent: true,
      hx: { [this.pid]: [] }, hxCtx: { [this.pid]: hxMsg.length },
      replies: { [this.pid]: { status: 'done', text: '' } },
      hxPolicy: {
        maxSteps: toolSteps, phases: 1, gatedMax: Math.max(1, toolSteps), timeoutMs, paceDone: true,
        autoOpts: { confirmAll: false, autoRead: true, whitelistReadOnly: false }
      },
      hxView: {
        render: () => {
          const steps = (round.hx[this.pid] || []).slice();
          if (typeof this.hooks.onSteps === 'function') this.hooks.onSteps(steps);
        },
        card: () => {}, persist: () => {},
        present: typeof this.hooks.present === 'function'
          ? this.hooks.present
          : ((txt) => hxDeepseekPresent(txt, this.pid)),
        scroll: () => {}, silentToast: true, activity: false, stopText: '用户停止循环。'
      }
    };
    this._active(round);
    try {
      if (hxLiveSite(p) && typeof paceWait === 'function') await paceWait(this.pid);
      if (this._stopped()) throw this._stopError();
      const t0 = Date.now();
      await runProvider(p, round, { text: hxMsg, files: [] }, timeoutMs);
      const rep0 = round.replies[this.pid];
      if (this._stopped() || round.aborted) throw this._stopError();
      if (!rep0 || rep0.status !== 'done') throw new Error((rep0 && rep0.error) || (p.name + ' 首轮协议发送失败'));
      await hxDrive(round, this.pid);
      const ms = Date.now() - t0;
      const steps = (round.hx[this.pid] || []).slice();
      if (typeof this.hooks.onSteps === 'function') this.hooks.onSteps(steps);
      if (this._stopped() || hxStopped.has(round.id)) throw this._stopError();
      const last = steps[steps.length - 1];
      if (!last) throw new Error(p.name + ' 未产生决策');
      if (last.k === 'error') throw new Error(last.text || (p.name + ' 工具循环失败'));
      if (last.k === 'cap') throw new Error(p.name + ' 达到本轮工具步数上限（' + toolSteps + ' 步）未收敛终答');
      if (last.k === 'stop') throw this._stopError();
      const fin = steps.slice().reverse().find((s) => s.k === 'final');
      const rep = round.replies[this.pid];
      let clean = fin ? fin.text : rep.text;
      clean = this._clean(clean);
      if (!clean) throw new Error(p.name + ' 返回为空');
      return {
        ok: true, status: 'done', text: clean, ms, steps,
        source: (fin && fin.source) || rep.source || 'dom',
        finishSignal: (fin && fin.finishSignal) || rep.finishSignal || '',
        complete: fin ? fin.complete !== false : rep.complete !== false,
        cutKind: (fin && fin.cutKind) || rep.cutKind || ''
      };
    } finally {
      this._inactive(round);
    }
  }
  async run(input) {
    const o = input || {};
    const prompt = String(o.prompt || '');
    const timeoutMs = o.timeoutMs || 180000;
    try {
      if (o.useTools) return await this._runTools(prompt, timeoutMs, o.toolSteps || 2);
      return await this._runDirect(prompt, timeoutMs);
    } catch (e) {
      const stopped = this._stopped() || (e && e.stopped) || String(e && e.message) === 'STOPPED' || String(e && e.message || '').includes('请求已取消');
      return { ok: false, status: stopped ? 'stopped' : 'failed', stopped, text: '', error: (e && e.message) || String(e) };
    }
  }
}
window.HxRunner = HxRunner;
