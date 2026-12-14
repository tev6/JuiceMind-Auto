
  /* ============================ 10. 动作编排 ============================ */

  const Actions = {
    async scan(verbose) {
      if (App.busy) return;
      PageModel.scope = null;
      let scan = PageModel.scan();
      // 练习题页的 IDE 是异步挂载的：刚进页面时可能只看到「Loading…」
      if (!scan.questions.length && $('[data-testid="ide-panel"]') && !$('.cm-editor,.monaco-editor')) {
        for (let i = 0; i < 8 && !$('.cm-editor,.monaco-editor'); i++) await sleep(500);
        PageModel.scope = null;
        scan = PageModel.scan();
      }
      App.scan = scan;
      // 每道题记下「它是在哪一页抓到的」：流程中途换了页面就不许再提交
      (scan.questions || []).forEach((q, i) => {
        q._idx = i;
        Nav.tag(q);
      });
      UI.renderQuestions();
      const n = scan.questions.length;
      const kinds = {
        class: L('课程首页', 'course home'),
        item: L('教学条目', 'lesson item'),
        quiz: L('测验', 'quiz'),
        gameroom: L('实时竞赛', 'live game'),
        course: L('公开课程', 'public course'),
        ide: 'IDE',
        generic: L('普通页面', 'page'),
      };
      const kindLabel = kinds[scan.kind] || scan.kind;
      UI.status(n ? L(`识别到 ${n} 道题`, `${n} question(s) found`) + ' · ' + kindLabel : L('未识别到题目', 'No questions found') + ' · ' + kindLabel);
      if (verbose) {
        UI.setTab('solve');
        if (!n) UI.toast(L('这一页没有可自动作答的题目', 'No auto-answerable questions here'));
        else UI.toast(L(`识别到 ${n} 道题`, `${n} question(s) found`));
      }
      return scan;
    },

    async solveOne(q) {
      if (App.busy) return;
      if (!this.ensureKey()) return;
      if (!q._pageMark) Nav.tag(q);
      App.busy = true;
      UI.setStopVisible(true);
      q.status = 'running';
      q.error = '';
      UI.refreshCard(q);
      UI.status(L('正在生成答案…', 'Generating…'), 'busy');
      try {
        const answer = await Solvers.solveOne(q, App.scan || { context: PageModel.contextText(), title: PageModel.title(), kind: PageModel.kind }, App.scan ? App.scan.questions.indexOf(q) : 0);
        q.answer = answer;
        q.status = 'done';
        UI.status(L('答案已生成', 'Answer ready'));
        UI.toast(L('已生成：', 'Done: ') + truncate(UI.answerPreview(q).replace(/\n/g, ' '), 60));
        if (Store.get('autoSubmit')) {
          const scan = App.scan || { context: PageModel.contextText(), title: PageModel.title(), kind: PageModel.kind };
          const idx = App.scan ? App.scan.questions.indexOf(q) : 0;
          const r = await this.applyWithVerify(q, scan, idx);
          if (r.ok && !r.skipSubmit) await Appliers.submit(q);
        }
      } catch (e) {
        q.status = 'error';
        q.error = e.message || String(e);
        q.supportedModels = (e && e.supportedModels) || null;
        UI.status(L('生成失败：', 'Failed: ') + q.error, 'err');
        UI.toast(L('生成失败：', 'Failed: ') + q.error, 3600);
      } finally {
        App.busy = false;
        UI.setStopVisible(false);
        UI.updateUsage();
        UI.refreshCard(q);
      }
    },

    /** 用户点「停止」：中断当前请求，保留已生成的内容 */
    stop() {
      const wasBusy = App.busy;
      HumanTyping.cancel();
      LLM.abort();
      // 正在等用户拍板的话，别让人干等：按「停下」处理
      this.resolveTestDecision('stop');
      this.resolveReview('stop');
      App.busy = false;
      App.stopMark++;
      this.setBusy(false);
      UI.setStopVisible(false);
      UI.status(wasBusy ? L('已停止', 'Stopped') : L('就绪', 'Ready'));
      if (wasBusy) UI.toast(L('已停止当前请求', 'Request stopped'));
    },

    /** 服务端说只支持某些模型名时，一键切过去并重试当前题 */
    async useModel(model, q) {
      Store.set({ model });
      UI.updateSub();
      UI.renderSettings();
      UI.toast(L('模型改为 ', 'Model set to ') + model, 1600);
      if (q) {
        q.supportedModels = null;
        q.error = '';
        await this.solveOne(q);
      }
    },

    /**
     * 生成答案。
     * @param {Array} [only] 只生成这些题的答案（已提交过的题不用白花 token）
     */
    async solveAll(only) {
      if (App.busy) return;
      const scan = App.scan;
      if (!scan || !scan.questions.length) {
        UI.toast(L('先扫描页面', 'Scan the page first'));
        return;
      }
      if (!this.ensureKey()) return;

      const qs = only || scan.questions;
      if (!qs.length) {
        UI.toast(L('没有需要生成答案的题', 'No question needs an answer'));
        return;
      }
      if (Store.get('batchSolve') !== false && qs.length > 1) {
        try {
          await this.solveAllBatch(scan, qs);
          return;
        } catch (e) {
          log('批量作答失败，改用逐题', e && e.message);
          UI.toast(L('批量失败，改用逐题生成', 'Batch failed, falling back to per-question'), 2400);
        }
      }

      App.busy = true;
      this.setBusy(true);
      UI.setStopVisible(true);
      let ok = 0;
      let fail = 0;
      try {
        for (let i = 0; i < qs.length; i++) {
          if (!App.busy) break;
          const q = qs[i];
          UI.status(L(`批量生成 ${i + 1}/${qs.length}…`, `Generating ${i + 1}/${qs.length}…`), 'busy');
          q.status = 'running';
          q.error = '';
          UI.refreshCard(q);
          try {
            q.answer = await Solvers.solveOne(q, scan, i);
            q.status = 'done';
            ok++;
          } catch (e) {
            q.status = 'error';
            q.error = (e && e.message) || String(e);
            q.supportedModels = (e && e.supportedModels) || null;
            fail++;
          }
          UI.refreshCard(q);
        }
      } finally {
        App.busy = false;
        this.setBusy(false);
        UI.setStopVisible(false);
        UI.updateUsage();
      }
      UI.status(L(`完成：成功 ${ok} · 失败 ${fail}`, `Done: ${ok} ok · ${fail} failed`), fail ? 'err' : undefined);
      if (ok) UI.toast(L(`已生成 ${ok} 道答案`, `${ok} answer(s) generated`));
    },

    /** 一次请求答完整页 */
    async solveAllBatch(scan, only) {
      const qs = only || scan.questions;
      App.busy = true;
      this.setBusy(true);
      UI.setStopVisible(true);
      qs.forEach((q) => {
        q.status = 'running';
        q.error = '';
        UI.refreshCard(q);
      });
      UI.status(L(`批量生成中（${qs.length} 题一次请求）…`, `Generating all ${qs.length} in one request…`), 'busy');

      try {
        const res = await Solvers.solveBatch(qs, scan);
        const byIdx = new Map(res.answers.map((a) => [a.idx, a.answer]));
        let ok = 0;
        const failed = [];
        qs.forEach((q, i) => {
          const a = byIdx.get(i);
          if (a) {
            q.answer = a;
            q.status = 'done';
            q.error = '';
            ok++;
          } else {
            q.status = 'error';
            q.error = L('这次批量没有返回这道题，点卡片上的「重新生成」单独重试', 'Not returned by the batch — hit Regenerate on this card');
            failed.push(i + 1);
          }
          UI.refreshCard(q);
        });
        UI.updateUsage();
        if (failed.length) {
          UI.status(L(`完成：${ok} 题成功，${failed.length} 题未返回`, `Done: ${ok} ok, ${failed.length} missing`), 'err');
          UI.toast(L(`${failed.length} 题未返回，可点卡片重新生成`, `${failed.length} missing — regenerate on the card`), 3600);
        } else {
          UI.status(L(`完成：${ok} 题（1 次请求）`, `Done: ${ok} answer(s) in one request`));
          UI.toast(L(`已生成 ${ok} 道答案（1 次请求）`, `${ok} answer(s) in one request`));
        }
        return { ok, failed };
      } finally {
        App.busy = false;
        this.setBusy(false);
        UI.setStopVisible(false);
        UI.updateUsage();
      }
    },

    /* ------------------------- 提交前的验证与确认 ------------------------- */

    /**
     * 跑一遍站点的验证。
     *
     * 两条路，按页面能提供什么来选：
     *   ① 有橙色「Tests」按钮 → 跑单元测试，失败能读到期望/实际输出（最准）
     *   ② 没有 Tests 按钮（有些编程题不配测试）→ 点「Run code」跑一遍，
     *      再跟课程正文里写的期望输出比对
     * 两条都不通才算「没验」，那种情况不会静默提交，会停下来问用户。
     */
    async verifyCode(q) {
      if (!Store.get('testVerify')) return { state: 'off' };
      if (!q || q.type !== 'code') return { state: 'off' };

      if (await Testers.waitAvailable(4000)) {
        UI.status(L('正在跑站点的 Tests 验证…', 'Running the site’s Tests…'), 'busy');
        const v = await Testers.verify();
        v.source = 'tests';
        return v;
      }

      if (await Runner.waitAvailable(2500)) {
        UI.status(L('这一题没有 Tests 按钮，改为运行程序比对输出…', 'No Tests button here — running the program and comparing the output…'), 'busy');
        const v = await Runner.verify();
        v.source = 'run';
        return v;
      }

      return { state: 'none', source: 'none', msg: 'no-tools' };
    },

    /**
     * 把失败摊给用户看，**等用户拍板**再继续。
     * 不自动重试：答错了就交出去改不回来，所以这一步必须由人来定。
     *
     * @param {number} [attempt] 这次跑的是第几次尝试（1 = 首次生成的程序）
     * @returns {Promise<'retry'|'submit'|'skip'|'stop'>}
     */
    askTestDecision(q, v, attempt) {
      const max = Math.min(6, Math.max(1, Number(Store.get('codeRetryMax')) || 3));
      const n = Math.max(1, Number(attempt) || 1);
      const retriesUsed = Math.max(0, n - 1); // 已经重写了几次
      const left = Math.max(0, max - retriesUsed);
      q.testResult = {
        state: 'failed',
        source: v.source || 'tests',
        summary: v.summary || {},
        failures: v.failures || [],
        attempt: n,
        retryLeft: left,
        waiting: true,
        canRetry: left > 0,
      };
      UI.setTab('solve');
      try {
        UI.setCollapsed(false);
      } catch (e) {
        /* ignore */
      }
      UI.refreshCard(q);
      const what = v.msg || Testers.describe(v.summary) || L('有没通过的用例', 'something did not pass');
      UI.status(L('验证没通过：等你确认怎么处理', 'Verification failed — waiting for your call'), 'err');
      UI.toast(
        L('没通过（' + what + '）：展开卡片上的详情，然后选「让 AI 再改一版」或「直接提交」', 'Did not pass (' + what + '): open the details on the card, then rewrite or submit') +
          (left ? '' : L('（重写次数已用完）', ' (no rewrites left)')),
        7000
      );
      return new Promise((resolve) => {
        App.testGate = { qid: q.id, resolve: resolve, attempt: n };
      });
    },

    /** 用户在卡片上点了按钮：把选择交回给等着的那一步 */
    resolveTestDecision(choice) {
      const gate = App.testGate;
      if (!gate) return false;
      App.testGate = null;
      try {
        gate.resolve(choice);
      } catch (e) {
        /* ignore */
      }
      return true;
    },

    /**
     * 交出去之前停下来，让用户看一眼。
     *
     * 文字题主观性强、交出去又改不回来，所以卡片上给一个**可以直接改**的文本框；
     * 改完点「确认提交」，改过的文字会写回页面再提交。
     * 其它题型（用户打开了「提交前都确认」）只做确认，不给改。
     *
     * @returns {Promise<{choice:'submit'|'skip'|'stop', text:string}>}
     */
    askReview(q, opts) {
      const editable = !!(opts && opts.editable);
      const text = ((q.answer && q.answer.answers) || []).join('\n\n');
      q.review = { waiting: true, editable: editable, text: text };
      UI.setTab('solve');
      try {
        UI.setCollapsed(false);
      } catch (e) {
        /* ignore */
      }
      UI.refreshCard(q);
      const msg = editable
        ? L('文字题先给你看一眼：可以直接改，改完点「确认提交」', 'Text answer ready — edit it on the card, then confirm')
        : L('按设置，提交前先等你确认', 'You asked to confirm before submitting');
      UI.status(msg, 'busy');
      UI.toast(msg, 6000);
      return new Promise((resolve) => {
        App.reviewGate = { qid: q.id, editable: editable, text: text, resolve: resolve };
      });
    },

    /** 用户在卡片上点了「确认提交 / 先不提交」 */
    resolveReview(choice, text) {
      const gate = App.reviewGate;
      if (!gate) return false;
      App.reviewGate = null;
      const t = typeof text === 'string' ? text : gate.text;
      try {
        gate.resolve({ choice: choice, text: t });
      } catch (e) {
        /* ignore */
      }
      return true;
    },

    /** 把用户在卡片上改过的文字写回页面 */
    async applyReviewText(q, text) {
      const t = String(text == null ? '' : text).trim();
      if (!t) return { ok: false, msg: L('答案被清空了，没有东西可交', 'The answer is empty — nothing to submit') };
      const parts = t.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
      q.answer = Object.assign({}, q.answer || {}, { answers: parts.length ? parts : [t] });
      return await Appliers.applyText(q, q.answer);
    },

    /**
     * 代码题的验证循环：跑一次 → 没过就把失败详情摊给用户 → 他说改就改，再跑一次。
     *
     * 和 v1.14 的区别：重写不再只给一次。每次都会把「第 N 次尝试」和上一次的失败信息
     * 一起喂给模型，上限由设置里的「代码题最多重写几次」控制（默认 3 次）。
     *
     * @returns {Promise<{stop:boolean, skipSubmit:boolean, state:string, needConfirm?:boolean}>}
     */
    async verifyLoop(q, scan, idx) {
      let attempt = 1;
      q.testResult = { state: 'running', attempt: attempt, source: '', waiting: false };
      UI.refreshCard(q);

      for (;;) {
        const v = await this.verifyCode(q);
        const source = v.source || 'tests';
        q._verifySource = source;

        if (v.state === 'passed') {
          q.testResult = {
            state: 'passed',
            source: source,
            summary: v.summary || {},
            expected: v.expected || '',
            actual: v.actual || '',
            failures: [],
            attempt: attempt,
            waiting: false,
          };
          UI.refreshCard(q);
          UI.status(source === 'run' ? L('运行输出与期望一致', 'Run output matches the lesson') : L('Test 通过', 'Tests passed'));
          return { stop: false, skipSubmit: false, state: 'passed' };
        }

        if (v.state === 'none' || v.state === 'error' || v.state === 'off') {
          // 没有能用的验证手段 / 验证没跑起来：不静默提交，交给用户确认
          q.testResult = {
            state: v.state === 'none' ? 'none' : 'error',
            source: source,
            summary: v.summary || {},
            expected: v.expected || '',
            actual: v.actual || '',
            failures: [],
            attempt: attempt,
            waiting: false,
            msg: v.msg || '',
          };
          UI.refreshCard(q);
          return { stop: false, skipSubmit: false, state: q.testResult.state, needConfirm: true };
        }

        // 没过：摊开详情，等用户拍板
        const choice = await this.askTestDecision(q, v, attempt);
        if (choice === 'stop') {
          q.testResult = Object.assign({}, q.testResult, { waiting: false });
          UI.refreshCard(q);
          return { stop: true, skipSubmit: true, state: 'failed' };
        }
        if (choice === 'skip') {
          q.testResult = Object.assign({}, q.testResult, { waiting: false });
          UI.refreshCard(q);
          return { stop: false, skipSubmit: true, state: 'failed' };
        }
        if (choice === 'submit') {
          q.testResult = Object.assign({}, q.testResult, { waiting: false });
          UI.refreshCard(q);
          return { stop: false, skipSubmit: false, state: 'failed' };
        }

        // retry：按失败信息重写 → 写回编辑器 → 再验一次
        const next = attempt + 1;
        UI.status(L('第 ' + (next - 1) + ' 次重写：按失败信息改程序…', 'Retry #' + (next - 1) + ': rewriting from the failure info…'), 'busy');
        try {
          const ans = await Solvers.retryWithTests(q, scan, idx, v.failures, next);
          q.answer = ans;
          q.status = 'done';
          q.error = '';
          UI.refreshCard(q);
          const r2 = await Appliers.apply(q);
          if (!r2.ok) {
            q.testResult = Object.assign({}, q.testResult, { waiting: false });
            UI.refreshCard(q);
            UI.status(L('改写结果写不进编辑器：', 'Could not write the rewrite into the editor: ') + r2.msg, 'err');
            return { stop: false, skipSubmit: true, state: 'failed', msg: r2.msg };
          }
          await Appliers.waitCodeSettled(q);
          attempt = next;
          q.testResult = { state: 'running', attempt: attempt, source: source, waiting: false };
          UI.refreshCard(q);
        } catch (e) {
          q.status = 'error';
          q.error = (e && e.message) || String(e);
          q.testResult = Object.assign({}, q.testResult, { waiting: false });
          UI.refreshCard(q);
          UI.status(L('重写失败：', 'Rewrite failed: ') + q.error, 'err');
          return { stop: false, skipSubmit: true, state: 'error' };
        }
      }
    },

    /**
     * 填入 → （代码题）验证 + 多轮重写 → （文字题 / 用户要求）提交前确认。
     *
     * 调用方拿到结果后自己去提交；`skipSubmit` 为真表示「这一题先别交」。
     *
     * @returns {{ok:boolean, msg?:string, skipSubmit?:boolean, verify?:object, pageChanged?:boolean}}
     */
    async applyWithVerify(q, scan, idx) {
      const r = await Appliers.apply(q);
      if (!r.ok) return { ok: false, msg: r.msg };

      // 页面在填的过程中被换掉：立刻停，别把答案交到别的页面上
      if (!Nav.samePage(q)) {
        UI.status(Nav.changedMsg(), 'err');
        return { ok: true, msg: r.msg, skipSubmit: true, pageChanged: true };
      }

      let verifyOut = null;
      if (q.type === 'code' && Store.get('testVerify')) {
        // Test 跑的是服务器上的代码，先等页面把代码同步过去
        await Appliers.waitCodeSettled(q);
        verifyOut = await this.verifyLoop(q, scan, idx);
        if (verifyOut.stop) return { ok: true, msg: r.msg, skipSubmit: true, verify: verifyOut };
        if (verifyOut.skipSubmit) return { ok: true, msg: r.msg, skipSubmit: true, verify: verifyOut };
      }

      const texty = q.type === 'short' || q.type === 'free';
      const needReview =
        Store.get('confirmSubmit') || // 用户要求「提交任何内容前都确认」
        (Store.get('reviewText') && texty) || // 文字题默认先给用户看一遍
        !!(verifyOut && verifyOut.needConfirm); // 有验证但认不出结果：不能静默提交

      if (needReview) {
        const res = await this.askReview(q, { editable: texty });
        // 不管用户怎么选，先把（可能改过的）文字落到页面，方便他自己手交
        if (texty) {
          const w = await this.applyReviewText(q, res.text);
          q.review = { waiting: false, editable: true, text: String(res.text || '') };
          if (!w.ok && res.choice === 'submit') {
            UI.refreshCard(q);
            return { ok: false, msg: w.msg };
          }
        } else {
          q.review = { waiting: false, editable: false, text: res.text };
        }
        UI.refreshCard(q);
        if (res.choice === 'stop' || res.choice === 'skip') {
          return { ok: true, msg: r.msg, skipSubmit: true };
        }
      }

      UI.refreshCard(q);
      return { ok: true, msg: r.msg, verify: verifyOut };
    },

    async fillOne(q) {
      if (!q.answer) {
        UI.toast(L('先点「生成」', 'Generate first'));
        return;
      }
      if (!q._pageMark) Nav.tag(q);
      const scan = App.scan || { context: PageModel.contextText(), title: PageModel.title(), kind: PageModel.kind };
      const idx = App.scan ? App.scan.questions.indexOf(q) : 0;
      const r = await this.applyWithVerify(q, scan, idx);
      UI.toast(r.msg || (r.ok ? L('已填入', 'Filled') : L('填入失败', 'Fill failed')), r.ok ? 1800 : 3200);
      UI.status(r.msg || '', r.ok ? undefined : 'err');
      if (r.ok && !r.skipSubmit && Store.get('autoSubmit')) {
        const s = await Appliers.submit(q);
        if (s.skipped) UI.toast(s.msg, 3200);
        else if (s.ok) UI.toast(s.msg);
      }
      return r;
    },

    async fillAll() {
      const scan = App.scan;
      if (!scan || !scan.questions.length) {
        UI.toast(L('先扫描页面', 'Scan the page first'));
        return;
      }
      let ok = 0;
      let skip = 0;
      let done = 0;
      let pageChanged = false;
      const page = Nav.begin();
      for (const q of scan.questions) {
        if (Nav.changed(page)) {
          pageChanged = true;
          break;
        }
        if (!q.answer) {
          skip++;
          continue;
        }
        // 已经交过的题不去动它的答案
        if (Appliers.submitState(q) !== 'open') {
          done++;
          continue;
        }
        const r = await Appliers.apply(q);
        if (r.ok) ok++;
        await sleep(220);
      }
      if (pageChanged) {
        UI.status(Nav.changedMsg(), 'err');
        UI.toast(Nav.changedMsg(), 6000);
        return;
      }
      const tail = skip ? L(` · ${skip} 题没有答案`, ` · ${skip} without answers`) : '';
      const tailDone = done ? L(` · ${done} 题已经提交过（跳过）`, ` · ${done} already submitted (skipped)`) : '';
      UI.status(L(`已填入 ${ok} 题`, `Filled ${ok}`) + tail + tailDone);
      UI.toast(L(`已填入 ${ok} 题`, `Filled ${ok}`) + (skip ? L(`，${skip} 题需要先生成`, `; ${skip} need generating first`) : '') + (done ? L(`，${done} 题已经提交过`, `; ${done} already submitted`) : ''));
    },

    /**
     * 一键完成：检测 → 生成 → 逐题填入 → 逐题提交。
     * 每道题走同一套流程：填入 → 提交 → 关掉站点的 Pending 弹层 → 判断这次提交成没成功。
     * 生成阶段沿用 v1.11 的批量作答（一次请求答完整页，省 token）；填入与提交逐题做，
     * 因为提交是「一道题一次」的动作，而且提交后答案就改不了了，必须逐题确认结果。
     */
    async autoFlow() {
      if (App.busy || App.flow) return;
      if (!this.ensureKey()) return;

      App.flow = true;
      const mark = App.stopMark; // 用户中途按「停止」时用它判断
      const page = Nav.begin(); // 用户中途换了页面就停：交到别人页面上改不回来
      const stat = { total: 0, filled: 0, submitted: 0, wrong: 0, skipped: 0, failed: [], blocked: false, pageChanged: false };
      try {
        // 1) 检测
        const scan = await this.scan(false);
        const qs = (scan && scan.questions) || [];
        stat.total = qs.length;
        if (!qs.length) {
          UI.toast(L('这一页没有可自动作答的题目', 'No auto-answerable questions here'));
          return;
        }

        // 1.5) 已经交过的题：不填、不碰按钮，也别白花 token
        const openQs = qs.filter((q) => Appliers.submitState(q) === 'open');
        if (!openQs.length) {
          const msg = Appliers.skippedMsg(Appliers.submitState(qs[0]));
          stat.skipped = qs.length;
          qs.forEach((q) => {
            q.submitStatus = 'skipped';
            UI.refreshCard(q);
          });
          UI.status(msg, 'err');
          UI.toast(msg, 4200);
          return stat;
        }
        const doneCount = qs.length - openQs.length;
        if (doneCount) {
          UI.toast(L(`其中 ${doneCount} 题已经提交过，会跳过`, `${doneCount} already submitted — will be skipped`), 2600);
        }

        // 2) 生成（批量优先，批量失败自动回退逐题）
        //    只给「还没提交过」的题生成答案 —— 已经交过的题不白花 token
        await this.solveAll(openQs);
        if (App.stopMark !== mark) {
          UI.status(L('已停止', 'Stopped'));
          return;
        }

        // 3) 逐题：填入 → 提交 → 关弹层 → 查错
        App.busy = true;
        this.setBusy(true);
        UI.setStopVisible(true);
        for (let i = 0; i < qs.length; i++) {
          if (!App.busy || App.stopMark !== mark) break;

          // 用户切了页面：手里的题目节点全是上一页的，交出去就收不回来了
          if (Nav.changed(page)) {
            stat.pageChanged = true;
            UI.status(Nav.changedMsg(), 'err');
            UI.toast(Nav.changedMsg(), 6000);
            break;
          }

          const q = qs[i];
          UI.status(L(`第 ${i + 1}/${qs.length} 题：填入并提交…`, `Question ${i + 1}/${qs.length}: filling and submitting…`), 'busy');

          // 已经交过的题：不填、不碰按钮，直接说清楚
          const st = Appliers.submitState(q);
          if (st !== 'open') {
            q.submitStatus = 'skipped';
            q.submitError = '';
            stat.skipped++;
            UI.refreshCard(q);
            continue;
          }

          if (!q.answer) {
            q.submitStatus = 'error';
            q.submitError = q.error || L('没有可用答案', 'no answer available');
            stat.failed.push({ n: i + 1, stage: L('生成', 'generate'), msg: q.submitError });
            UI.refreshCard(q);
            continue;
          }

          const r = await this.applyWithVerify(q, scan, i);
          if (!r.ok) {
            q.submitStatus = 'error';
            q.submitError = r.msg;
            stat.failed.push({ n: i + 1, stage: L('填入', 'fill'), msg: r.msg });
            UI.refreshCard(q);
            continue;
          }
          stat.filled++;

          // 用户选择「不提交」：这题先放着
          if (r.skipSubmit) {
            q.submitStatus = 'skipped';
            q.submitError = '';
            stat.skipped++;
            UI.refreshCard(q);
            continue;
          }

          const s = await Appliers.submit(q);
          if (s.pageChanged) {
            // 提交前发现页面已经不是原来那一页了：就地停下，别继续错下去
            stat.pageChanged = true;
            q.submitStatus = 'skipped';
            q.submitError = s.msg;
            UI.refreshCard(q);
            UI.status(s.msg, 'err');
            break;
          }
          if (s.skipped) {
            // 中途才发现这题交过了：不碰按钮，如实标出来
            q.submitStatus = 'skipped';
            q.submitError = '';
            stat.skipped++;
          } else if (s.ok) {
            q.submitStatus = s.wrong ? 'wrong' : 'submitted';
            q.submitError = '';
            stat.submitted++;
            if (s.wrong) stat.wrong++;
          } else {
            q.submitStatus = 'error';
            q.submitError = s.err || s.msg;
            stat.failed.push({ n: i + 1, stage: L('提交', 'submit'), msg: q.submitError });
            // 弹窗关不掉 → 页面被挡住，后面的题也提交不了，就地停下
            if (s.blocked) {
              stat.blocked = true;
              UI.refreshCard(q);
              break;
            }
          }
          UI.refreshCard(q);
          await sleep(200);
        }
      } finally {
        App.flow = false;
        App.busy = false;
        this.setBusy(false);
        UI.setStopVisible(false);
        UI.updateUsage();
      }

      // 中途换了页面：先说这一条，别让用户以为流程正常跑完了
      if (stat.pageChanged) {
        const msg =
          Nav.changedMsg() +
          (stat.submitted ? L(`已经交出去 ${stat.submitted} 题。`, ` ${stat.submitted} answer(s) went in before that.`) : '');
        UI.status(msg, 'err');
        UI.toast(msg, 6000);
        return stat;
      }

      // 汇总：答案提交后改不了了，有问题必须说清楚
      const head = L(`完成：已提交 ${stat.submitted}/${stat.total}`, `Done: ${stat.submitted}/${stat.total} submitted`);
      const extra = stat.wrong ? L(`，${stat.wrong} 题被判为不正确`, `, ${stat.wrong} marked incorrect`) : '';
      const skipNote = stat.skipped
        ? L(`，跳过 ${stat.skipped} 题（已经提交过）`, `, ${stat.skipped} skipped (already submitted)`)
        : '';
      if (!stat.failed.length && stat.skipped && stat.skipped === stat.total) {
        const msg = L('这一页已经提交过了，没有可提交的内容', 'This page was already submitted — nothing to submit');
        UI.status(msg, 'err');
        UI.toast(msg, 4200);
        return stat;
      }
      if (stat.failed.length) {
        const detail = stat.failed.map((f) => `#${f.n} ${f.stage}: ${f.msg}`).join(' | ');
        UI.status(head + extra + skipNote + L(`，${stat.failed.length} 题有问题`, `, ${stat.failed.length} problem(s)`), 'err');
        UI.toast(head + extra + skipNote + L(`，${stat.failed.length} 题有问题`, `, ${stat.failed.length} problem(s)`), 5200);
        log('自动提交完成，有问题：', detail);
      } else {
        UI.status(head + extra + skipNote, stat.wrong ? 'err' : undefined);
        UI.toast(head + extra + skipNote, stat.wrong ? 4200 : 3000);
      }
      return stat;
    },

    setBusy(on) {
      const r = UI.refs;
      ['btn-scan', 'btn-solve', 'btn-fill', 'btn-auto'].forEach((k) => {
        if (r[k]) r[k].disabled = !!on;
      });
    },

    ensureKey() {
      const cfg = Store.get();
      if (!cfg.apiKey) {
        UI.setTab('cfg');
        UI.status(L('请先填写 API Key', 'API key required'), 'err');
        UI.toast(L('先在「设置」里填 API Key 和模型', 'Set API key and model in Settings first'));
        try {
          UI.refs.cfg.querySelector('[data-k="apiKey"]').focus();
        } catch (e) {
          /* ignore */
        }
        return false;
      }
      if (!cfg.model) {
        UI.setTab('cfg');
        UI.toast(L('请填写模型名，例如 gpt-4o-mini', 'Enter a model name, e.g. gpt-4o-mini'));
        return false;
      }
      return true;
    },

    /* ------------------------- 对话 ------------------------- */

    async sendChat() {
      if (App.busy) return;
      const input = UI.refs['chat-in'];
      const text = (input.value || '').trim();
      if (!text) return;
      if (!this.ensureKey()) return;
      input.value = '';
      App.chat.push({ role: 'user', content: text });
      UI.renderChat();

      App.busy = true;
      const cfg = Store.get();
      const sys = [
        'You are a study assistant on the JuiceMind learning platform. Answer the student\'s question.',
        'If the question is about the current page, give the answer and key steps directly.',
        `Answer in ${outputLanguageName()}.`,
      ].join('\n');
      const ctx = PageModel.contextText(3000);
      const messages = [{ role: 'system', content: sys }];
      if (ctx) messages.push({ role: 'system', content: '以下是当前页面内容（供参考）：\n' + ctx });
      for (const m of App.chat.slice(-8)) messages.push({ role: m.role, content: m.content });

      const bubble = UI.appendChat('assistant', '');
      bubble.classList.add('streaming');
      UI.setStopVisible(true);
      UI.status(L('思考中…', 'Thinking…'), 'busy');
      let acc = '';
      let firstDelta = true;
      const budget = Number(Store.get('summaryTokens')) || 4096;
      try {
        const res = await LLM.chat({
          messages,
          stream: !!cfg.stream,
          json: false,
          maxTokens: budget,
          onDelta: (piece) => {
            if (firstDelta) {
              firstDelta = false;
              UI.status(L('接收中…', 'Receiving…'), 'busy');
            }
            acc += piece;
            UI.updateBubble(bubble, acc);
          },
        });
        if (!acc && res && res.text) {
          // 服务端没走流式（或没有增量），直接用整段结果
          acc = res.text;
          UI.updateBubble(bubble, acc);
        }
        if (!acc) {
          const res2 = await LLM.chat({ messages, stream: false, json: false, maxTokens: budget });
          acc = res2.text;
          UI.updateBubble(bubble, acc);
        }
        if (!acc) acc = L('（模型没有返回内容）', '(model returned nothing)');
        UI.fillBubble(bubble, 'assistant', acc);
        App.chat.push({ role: 'assistant', content: acc });
        UI.status(L('就绪', 'Ready'));
      } catch (e) {
        const stopped = e && e.name === 'AbortError';
        if (stopped && acc) {
          // 主动停止：保留已生成的部分
          UI.fillBubble(bubble, 'assistant', acc + '\n\n_' + L('（已停止）', '(stopped)') + '_');
          App.chat.push({ role: 'assistant', content: acc + '\n\n_' + L('（已停止）', '(stopped)') + '_' });
          UI.status(L('已停止', 'Stopped'));
        } else {
          bubble.remove();
          App.chat.push({ role: 'assistant', content: '【' + L('请求失败', 'Request failed') + '】' + e.message });
          UI.appendChat('assistant', '【' + L('请求失败', 'Request failed') + '】' + e.message);
          UI.status(L('请求失败：', 'Request failed: ') + e.message, 'err');
        }
      } finally {
        bubble.classList.remove('streaming');
        App.busy = false;
        UI.setStopVisible(false);
        UI.updateUsage();
      }
    },

    /* ------------------------- 总结 ------------------------- */

    /** 把当前页正文压缩成速学笔记（结果作为一条聊天消息） */
    async summarize() {
      if (App.busy) return;
      if (!this.ensureKey()) return;
      const ctx = PageModel.contextText(Math.max(Number(Store.get('contextChars')) || 6000, 8000));
      if (!ctx || ctx.length < 80) {
        UI.toast(L('这一页没有可总结的正文', 'No text to summarize on this page'));
        return;
      }

      App.busy = true;
      UI.setStopVisible(true);
      UI.setTab('chat');
      UI.status(L('正在总结本页…', 'Summarizing…'), 'busy');
      const bubble = UI.startSummaryBubble();

      const outEn = outputLanguage() === 'en';
      const sys = outEn
        ? [
            'You are a study assistant. Turn the course text the user provides into quick-study notes, so a student can grasp the key points without reading the whole page.',
            'Use ONLY the provided text. Never add facts that are not in it.',
            'Output strictly in the Markdown structure below. No preamble, no closing remarks.',
            '',
            '## One-line summary',
            '(one sentence on what this page teaches)',
            '',
            '## Key points',
            '- (4-8 bullets, each with a one-line explanation)',
            '',
            '## Glossary',
            '| Term | Meaning |',
            '| --- | --- |',
            '(3-8 rows)',
            '',
            '## Pitfalls',
            '- (2-4 bullets; write "No obvious pitfalls" if there really are none)',
            '',
            '## Self-check',
            '1. (2-3 questions, put the answer in parentheses)',
            '',
            'Write everything in ENGLISH, including all headings, table headers and the content itself. Never mix in Chinese characters. Total length 250-400 words.',
          ].join('\n')
        : [
            '你是学习助手。把用户给出的课程正文整理成「速学笔记」，帮助学生不用读完原文也能抓住重点。',
            '只依据正文，不要补充正文里没有的内容；正文没提的不要写。',
            '严格按下面的 Markdown 结构输出，不要开场白、不要结束语：',
            '',
            '## 一句话总结',
            '（一句话概括这页讲什么）',
            '',
            '## 核心要点',
            '- （4~8 条，每条一句话解释）',
            '',
            '## 关键术语',
            '| 术语 | 含义 |',
            '| --- | --- |',
            '（3~8 行）',
            '',
            '## 易错点',
            '- （2~4 条；确实没有就写「无明显易错点」）',
            '',
            '## 自测',
            '1. （2~3 个问题，答案放在括号里）',
            '',
            '全部用中文书写，包括所有小标题、表头与正文，不要夹杂英文句子。总长度 300~500 字。',
          ].join('\n');

      const messages = [
        { role: 'system', content: sys },
        {
          role: 'user',
          content: outEn
            ? 'Course title: ' + PageModel.title() + '\n\nContent:\n' + ctx + '\n\n(Reply entirely in English.)'
            : '课程标题：' + PageModel.title() + '\n\n正文：\n' + ctx + '\n\n（全部用中文回复。）',
        },
      ];

      let acc = '';
      let first = true;
      try {
        const res = await LLM.chat({
          messages,
          stream: true, // 总结固定走流式：边生成边显示
          json: false,
          maxTokens: Number(Store.get('summaryTokens')) || 4096,
          onDelta: (piece) => {
            if (first) {
              first = false;
              UI.status(L('接收中…', 'Receiving…'), 'busy');
            }
            acc += piece;
            UI.updateSummaryBubble(bubble, acc);
          },
        });
        if (!acc && res && res.text) {
          acc = res.text;
          UI.updateSummaryBubble(bubble, acc);
        }
        if (!acc) throw new Error(L('模型没有返回内容', 'Model returned nothing'));
        UI.finishSummaryBubble(bubble, acc);
        App.chat.push({ role: 'assistant', content: acc, kind: 'summary' });
        UI.status(L('总结完成', 'Summary ready'));
        UI.toast(L('总结完成', 'Summary ready'));
      } catch (e) {
        if (e && e.name === 'AbortError') {
          if (acc) {
            UI.finishSummaryBubble(bubble, acc);
            App.chat.push({ role: 'assistant', content: acc, kind: 'summary' });
          } else {
            bubble.remove();
          }
          UI.status(L('已停止', 'Stopped'));
        } else {
          bubble.remove();
          UI.status(L('总结失败：', 'Summary failed: ') + e.message, 'err');
          UI.toast(L('总结失败：', 'Summary failed: ') + e.message, 3600);
        }
      } finally {
        App.busy = false;
        UI.setStopVisible(false);
        UI.updateUsage();
      }
    },

    /* ------------------------- 连接测试 ------------------------- */

    async testConnection() {
      UI.saveSettings();
      const cfg = Store.get();
      if (!cfg.apiKey) {
        UI.toast(L('先填 API Key', 'Set API key first'));
        return;
      }
      UI.status(L('正在测试连接…', 'Testing connection…'), 'busy');
      try {
        const res = await LLM.chat({
          messages: [
            { role: 'system', content: '只回复 OK 两个字母。' },
            { role: 'user', content: 'ping' },
          ],
          stream: false,
          json: false,
          timeout: 45000,
        });
        UI.updateUsage();
        UI.status(L('连接正常：', 'Connection OK: ') + truncate(oneLine(res.text), 40));
        UI.toast(L('连接成功 ✓ ', 'Connected ✓ ') + (res.model || cfg.model), 2600);
      } catch (e) {
        UI.status(L('连接失败：', 'Connection failed: ') + e.message, 'err');
        UI.toast(L('连接失败：', 'Connection failed: ') + e.message, 4200);
      }
    },
  };

  /* ============================ 11. 启动 ============================ */

  function waitForContent(timeout) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const sel = WIDGET_SELECTORS.join(',') + ',.ProseMirror,.monaco-editor';
      const tick = () => {
        let has = false;
        try {
          has = !!document.querySelector(sel);
        } catch (e) {
          has = false;
        }
        if (has || Date.now() - t0 > (timeout || 15000)) resolve(has);
        else setTimeout(tick, 400);
      };
      tick();
    });
  }

  const Bootstrap = {
    async start() {
      NetTap.start();
      Router.start();

      const mountWhenReady = () => {
        if (document.body) UI.mount();
        else setTimeout(mountWhenReady, 100);
      };
      mountWhenReady();

      // 首次使用引导
      setTimeout(() => {
        const cfg = Store.get();
        if (!cfg.apiKey && UI.refs) {
          UI.setTab('cfg');
          UI.status(L('首次使用：填写 API Key 与模型', 'First run: fill in API key and model'));
        }
      }, 600);

      Router.on(async () => {
        log('路由变化', location.pathname);
        App.scan = null;
        PageModel.scope = null;
        App.chat = [];
        if (UI.refs) {
          UI.renderQuestions();
          UI.renderChat();
        }
        if (Store.get('autoRun')) {
          await waitForContent(12000);
          await sleep(400);
          await Actions.scan(false);
          if (App.scan && App.scan.questions.length) await Actions.solveAll();
        }
      });

      // 请求重试时给出可见反馈
      LLM.onRetry = (err, n, max) => {
        if (UI.refs) UI.status(L('请求失败，重试中 ', 'Retrying ') + n + '/' + max + '…', 'busy');
      };

      // 快捷键：用 e.code 判断物理键位，Mac 的 Option+J 会变成字符（∆），不能靠 e.key
      window.addEventListener(
        'keydown',
        (e) => {
          if (!e.altKey) return;
          const code = e.code || '';
          const key = (e.key || '').toLowerCase();
          if (code === 'KeyJ' || key === 'j') {
            e.preventDefault();
            UI.toggleVisible();
          } else if (code === 'Enter' || key === 'enter') {
            e.preventDefault();
            Actions.solveAll();
          } else if ((code === 'KeyS' || key === 's') && e.shiftKey) {
            e.preventDefault();
            Actions.scan(true);
          }
        },
        true
      );

      // 调试入口
      try {
        W.__JMAI__ = { App, UI, Actions, PageModel, Solvers, HumanTyping, Appliers, ParsonsHelper, Testers, Runner, Nav, failKindLabel, stripMd, LLM, NetTap, Store, Theme, MD, copyText, PRESETS, modelSuggestions, IS_MAC, curLang, outputLanguage, outputLanguageName, VERSION };
      } catch (e) {
        /* ignore */
      }

      // 首次自动扫描（页面可能还在渲染，等内容出现）
      if (Store.get('autoRun')) {
        await waitForContent(15000);
        await sleep(500);
        await Actions.scan(false);
      }

      log('已就绪 v' + VERSION);
    },
  };

  Bootstrap.start();
})();
