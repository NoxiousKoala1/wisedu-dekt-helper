// 金智二课学时申报助手 (Wisedu EMAP DEKT Helper) - Side Panel 控制器
(function () {
  const M = window.DEKT_MEDIA;
  const CATS = window.DEKT_CATEGORIES;

  const state = {
    queue: [], // [{ id, status: 'pending'|'done'|'skip', desc, date, dateSrc, xn, xq, mk, cj, xm, remark, dupWarn, photoNames:[], files:[{name,type,dataUrl,sha256,dhash}] }]
    selectedIdx: -1,
    history: [],
    aiConfig: { baseUrl: "", apiKey: "", model: "" },
    targetUrlPrefix: "",
    fillMode: "mouse", // "mouse"（默认稳妥） | "native"（原生 jQWidgets 接口）
    autoRunning: false,
    autoStopRequested: false,
    activeTabId: null
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function toast(msg, ms = 2600) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), ms);
  }

  function genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  // ---------- Storage（仅存配置与轻量元数据，避免大图爆 local storage） ----------
  async function loadAiConfig() {
    const res = await chrome.storage.local.get(["dekt_ai_config", "dekt_fill_mode", "dekt_target_url"]);
    if (res.dekt_ai_config) {
      state.aiConfig = res.dekt_ai_config;
      $("#aiBaseUrl").value = state.aiConfig.baseUrl || "";
      $("#aiApiKey").value = state.aiConfig.apiKey || "";
      $("#aiModel").value = state.aiConfig.model || "";
    }
    if (res.dekt_target_url) {
      state.targetUrlPrefix = res.dekt_target_url;
      const inp = $("#targetUrlPrefix");
      if (inp) inp.value = state.targetUrlPrefix;
    }
    if (res.dekt_fill_mode === "native" || res.dekt_fill_mode === "mouse") {
      state.fillMode = res.dekt_fill_mode;
    }
    updateModeButtons();
    updateAiButtonState();
  }

  function matchesTargetUrl(url) {
    if (!url || !state.targetUrlPrefix) return false;
    return url.startsWith(state.targetUrlPrefix);
  }

  function updateModeButtons() {
    $$(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === state.fillMode);
    });
  }

  $$(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.fillMode = btn.dataset.mode === "native" ? "native" : "mouse";
      updateModeButtons();
      await chrome.storage.local.set({ dekt_fill_mode: state.fillMode });
      toast(
        state.fillMode === "mouse"
          ? "已切换为：鼠标模拟模式（逐项展开点击并精确校验）"
          : "已切换为：原生接口模式（直接调用 jQWidgets 接口快速选中）"
      );
    });
  });

  function updateAiButtonState() {
    const hasAi = !!(state.aiConfig.baseUrl && state.aiConfig.model);
    $("#btnRunAiAll").disabled = !hasAi || state.queue.length === 0;
    $("#aiHint").textContent = hasAi
      ? `已启用 AI 视觉识别：${state.aiConfig.model}（点上方按钮可批量识别活动名/日期/分类）`
      : "提示：未配置 AI Key 时可直接使用本地 EXIF 日期 + 规则匹配，并手动微调活动名称。";
  }

  // ---------- Tabs ----------
  $$(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".tab").forEach((b) => b.classList.remove("active"));
      $$(".panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`#tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  function switchTab(name) {
    const btn = $(`.tab[data-tab="${name}"]`);
    if (btn) btn.click();
  }

  // ---------- Active Tab / Content Script 通信 ----------
  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    state.activeTabId = tab?.id || null;
    return tab;
  }

  async function sendToPage(message) {
    const tab = await getActiveTab();
    if (!state.targetUrlPrefix) {
      throw new Error("请先在「设置」中填写目标系统 URL 前缀并授权");
    }
    if (!tab || !matchesTargetUrl(tab.url)) {
      throw new Error("请先切换到已配置的目标第二课堂「参与学时申报」页面（#/cyxssb）");
    }
    try {
      return await chrome.tabs.sendMessage(tab.id, message);
    } catch (e) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
      return await chrome.tabs.sendMessage(tab.id, message);
    }
  }

  async function refreshPageStatus() {
    const pill = $("#pageStatus");
    if (!state.targetUrlPrefix) {
      pill.className = "status-pill status-warn";
      pill.textContent = "请先在「设置」配置系统地址";
      return;
    }
    try {
      const res = await sendToPage({ type: "DEKT_PING" });
      if (res && res.ok) {
        if (res.isCyxssb) {
          pill.className = "status-pill status-ok";
          pill.textContent = res.modalOpen ? "已连接 · 弹窗已打开" : "已连接 · 参与学时申报";
        } else {
          pill.className = "status-pill status-warn";
          pill.textContent = "已连接 · 请切到 #/cyxssb";
        }
      }
    } catch (e) {
      pill.className = "status-pill status-err";
      pill.textContent = "未检测到目标 DEKT 页面";
    }
  }

  // ---------- 历史记录查重 ----------
  async function checkHistoryDuplicates(silent = false) {
    try {
      const res = await sendToPage({ type: "DEKT_FETCH_HISTORY" });
      if (!res || !res.ok) throw new Error(res?.error || "获取历史记录失败");
      state.history = res.records || [];
      let dupCount = 0;
      state.queue.forEach((item) => {
        item.dupWarn = "";
        if (!item.date) return;
        const hit = state.history.find((h) => {
          const sameDate = h.date && h.date === item.date;
          const sameProj = h.xm && item.xm && h.xm === item.xm;
          if (sameDate && sameProj) return true;
          if (h.date && h.date.slice(0, 7) === item.date.slice(0, 7) && sameProj && !h.xm.includes("其他主题教育") && !h.xm.includes("社团文化节")) {
            return true;
          }
          if (h.raw && item.date && h.raw.includes(item.date) && item.xm && h.raw.includes(item.xm)) {
            return true;
          }
          return false;
        });
        if (hit) {
          dupCount++;
          item.dupWarn = `疑似与历史重复：${hit.date} ${hit.xm || ""}（${hit.status || "已存在"}）`;
        }
      });
      renderQueue();
      if (!silent) {
        toast(`已核对 ${state.history.length} 条历史记录，发现 ${dupCount} 条疑似重复`);
      }
    } catch (e) {
      if (!silent) toast(e.message);
    }
  }

  // ---------- 照片导入 + EXIF + 去重 ----------
  async function handlePhotoFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;

    const skipDup = $("#chkSkipDup").checked;
    const skipNoDate = $("#chkSkipNoDate").checked;
    const existingSha = new Set();
    const existingDhash = [];
    state.queue.forEach((it) => {
      (it.files || []).forEach((f) => {
        if (f.sha256) existingSha.add(f.sha256);
        if (f.dhash) existingDhash.push(f.dhash);
      });
    });

    let added = 0;
    let skipped = 0;
    toast(`正在分析 ${files.length} 张照片…`, 4000);

    for (const file of files) {
      if (file.size > 5 * 1024 * 1024) {
        skipped++;
        continue;
      }
      const buf = await file.arrayBuffer();
      const sha256 = await M.sha256Hex(buf);
      if (skipDup && existingSha.has(sha256)) {
        skipped++;
        continue;
      }

      const dataUrl = await M.fileToDataUrl(file);
      let dhash = null;
      try {
        const img = await M.loadImage(dataUrl);
        dhash = M.computeDHash(img);
      } catch (e) {}

      if (skipDup && dhash && existingDhash.some((h) => M.hamming(h, dhash) <= 4)) {
        skipped++;
        continue;
      }

      existingSha.add(sha256);
      if (dhash) existingDhash.push(dhash);

      // 日期优先级：EXIF -> 文件名时间戳 -> 文件修改时间
      const exifDate = M.parseJpegExifDate(buf);
      const fnDate = M.parseFilenameDate(file.name);
      const mtDate = file.lastModified
        ? M.formatDate(
            new Date(file.lastModified).getFullYear(),
            new Date(file.lastModified).getMonth() + 1,
            new Date(file.lastModified).getDate()
          )
        : "";
      const bestDate = exifDate || fnDate || "";
      const dateSrc = exifDate ? "EXIF拍摄时间" : fnDate ? "文件名时间" : mtDate ? `仅文件修改时间(${mtDate})` : "未识别";

      const baseTitle = file.name.replace(/\.[^.]+$/, "").replace(/^[0-9a-f]{24,}$/i, "").trim();
      const match = window.matchDektCategory(baseTitle);
      const { xn, xq } = window.inferAcademicYearTerm(bestDate || mtDate);

      state.queue.push({
        id: genId(),
        status: !bestDate && skipNoDate ? "skip" : "pending",
        desc: baseTitle || "",
        date: bestDate || "",
        dateSrc,
        xn: xn || "2025-2026学年",
        xq: xq || "第一学期",
        mk: match.mk,
        cj: match.cj,
        xm: match.xm,
        remark: "",
        dupWarn: "",
        files: [{ name: file.name, type: file.type || "image/jpeg", dataUrl, sha256, dhash }]
      });
      added++;
    }

    if (state.selectedIdx < 0 && state.queue.length > 0) {
      state.selectedIdx = Math.max(0, state.queue.findIndex((i) => i.status === "pending"));
    }
    updateAiButtonState();
    renderQueue();
    switchTab("queue");
    toast(`已添加 ${added} 条，跳过重复/超限 ${skipped} 张`);
    if (added > 0) checkHistoryDuplicates(true);
  }

  // ---------- AI 视觉识别（OpenAI 兼容接口） ----------
  async function recognizeItemWithAi(item) {
    const { baseUrl, apiKey, model } = state.aiConfig;
    if (!baseUrl || !model) throw new Error("请先在「AI 设置」配置接口地址与模型");
    if (!item.files || !item.files.length) throw new Error("该条目没有照片");

    const img = await M.loadImage(item.files[0].dataUrl);
    const aiUrl = M.imageToAiDataUrl(img, 1280, 0.82);

    const categorySummary = Object.entries(CATS)
      .map(([mk, levels]) =>
        Object.entries(levels)
          .map(([cj, arr]) => `${mk}/${cj}: ${arr.join("、")}`)
          .join("\n")
      )
      .join("\n");

    const prompt = [
      "请识别这张高校第二课堂活动照片，返回严格 JSON（不要 markdown 代码块），字段如下：",
      '{"title":"画面中的完整活动名称（简洁准确）","date":"YYYY-MM-DD（仅当画面/海报/水印明确写出年月日时填写，否则返回空字符串）","mk":"课程模块","cj":"所属层级","xm":"项目"}',
      "课程模块/所属层级/项目必须从以下真实列表中逐字选择：",
      categorySummary
    ].join("\n");

    const endpoint = baseUrl.replace(/\/+$/, "") + "/chat/completions";
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

    const resp = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: aiUrl } }
            ]
          }
        ]
      })
    });

    if (!resp.ok) {
      const t = await resp.text();
      throw new Error(`AI 接口错误 HTTP ${resp.status}: ${t.slice(0, 120)}`);
    }
    const json = await resp.json();
    const raw = json?.choices?.[0]?.message?.content || "";
    const jsonMatch = /\{[\s\S]*\}/.exec(raw);
    if (!jsonMatch) throw new Error("AI 返回格式无法解析");
    const parsed = JSON.parse(jsonMatch[0]);

    if (parsed.title) item.desc = String(parsed.title).trim();
    if (parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)) {
      item.date = parsed.date;
      item.dateSrc = "AI画面识别";
      const yt = window.inferAcademicYearTerm(item.date);
      if (yt.xn) item.xn = yt.xn;
      if (yt.xq) item.xq = yt.xq;
      if (item.status === "skip" && item.date) item.status = "pending";
    }
    if (parsed.mk && CATS[parsed.mk]) {
      item.mk = parsed.mk;
      const levels = CATS[parsed.mk];
      if (parsed.cj && levels[parsed.cj]) {
        item.cj = parsed.cj;
        if (parsed.xm && levels[parsed.cj].includes(parsed.xm)) {
          item.xm = parsed.xm;
        }
      }
    } else if (item.desc) {
      const fallback = window.matchDektCategory(item.desc);
      item.mk = fallback.mk;
      item.cj = fallback.cj;
      item.xm = fallback.xm;
    }
    return item;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function updateAutoBanner(title, sub, show = true) {
    const banner = $("#autoBanner");
    if (!banner) return;
    banner.classList.toggle("hidden", !show);
    if (show) {
      $("#autoBannerTitle").textContent = title || "全自动提交运行中…";
      $("#autoBannerSub").textContent = sub || "";
    }
    const runBtn = $("#btnRunAutoQueue");
    if (runBtn) {
      runBtn.disabled = state.autoRunning;
      runBtn.textContent = state.autoRunning ? "全自动运行中（可点上方停止）" : "全自动连续提交剩余队列";
    }
  }

  async function fillItemData(item) {
    if (!item.date) throw new Error("缺少课程开展日期");
    if (!String(item.desc || "").trim()) throw new Error("缺少具体描述（活动名称）");

    const tab = await getActiveTab();
    if (!tab || !matchesTargetUrl(tab.url)) {
      throw new Error("请先切换到已配置的目标第二课堂「参与学时申报」页面（#/cyxssb）");
    }

    let mainDropdownsOk = false;
    let mainResult = null;
    if (state.fillMode === "native") {
      try {
        const execRes = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          args: [{ xn: item.xn, xq: item.xq, mk: item.mk, cj: item.cj, xm: item.xm }],
          func: async (cfg) => {
            const delay = (ms) => new Promise((r) => setTimeout(r, ms));
            const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
            const strip = (s) => norm(s).replace(/[\s•·\-—_（）()“”"‘’'、，,。.]/g, "");
            const $ = window.jQuery || window.$;
            if (!$ || !$.fn || !$.fn.jqxDropDownList) {
              return { supported: false };
            }

            let form = document.querySelector("#dekt-hdsb-hdsbform");
            if (!form || form.offsetParent === null) {
              const addBtn = document.querySelector('a#hdxx-hd-add[data-action="活动新增"]');
              if (!addBtn) return { ok: false, error: "未找到「申报」按钮" };
              addBtn.click();
              for (let i = 0; i < 40; i++) {
                await delay(150);
                form = document.querySelector("#dekt-hdsb-hdsbform");
                if (form && form.offsetParent !== null) break;
              }
              await delay(500);
            }

            const selectNative = async (field, targetText, opts = {}) => {
              const { avoidText = null, preferText = null, pickFirstValid = false } = opts;
              const el = document.querySelector(`[data-field="${field}"] div[data-name="${field}"][role="combobox"]`);
              if (!el) return { ok: false, error: `未找到控件 ${field}` };
              const $el = $(el);

              let items = [];
              for (let i = 0; i < 45; i++) {
                try {
                  items = ($el.jqxDropDownList("getItems") || []).filter(
                    (it) => it && norm(it.label) && norm(it.label) !== "请选择..."
                  );
                } catch (e) {
                  return { supported: false };
                }
                if (items.length > 0) break;
                await delay(150);
              }
              if (!items.length) return { ok: false, error: `字段「${field}」选项加载超时` };

              let chosen = null;
              if (pickFirstValid) {
                const validList = items.filter((it) => !(avoidText && norm(it.label).includes(avoidText)));
                if (preferText && validList.length) {
                  chosen = validList.find((it) => norm(it.label).includes(preferText));
                  if (!chosen) chosen = validList.find((it) => /参与|听众|参加|合格/.test(norm(it.label)));
                }
                if (!chosen) chosen = validList[0] || items[0];
              } else {
                const want = norm(targetText);
                chosen = items.find((it) => norm(it.label) === want);
                if (!chosen) chosen = items.find((it) => strip(it.label) === strip(want));
                if (!chosen) chosen = items.find((it) => norm(it.label).includes(want) || want.includes(norm(it.label)));
              }
              if (!chosen) {
                return {
                  ok: false,
                  error: `「${field}」未找到: ${targetText}（可用数: ${items.length}）`
                };
              }

              try { $el.jqxDropDownList("close"); } catch (e) {}
              $el.jqxDropDownList("selectIndex", chosen.index);
              $el.trigger("change");
              await delay(120);
              const selectedNow = $el.jqxDropDownList("getSelectedItem");
              return { ok: true, label: selectedNow ? norm(selectedNow.label) : norm(chosen.label) };
            };

            const rXn = await selectNative("XN", cfg.xn);
            if (!rXn.ok) return rXn;
            const rXq = await selectNative("XQ", cfg.xq);
            if (!rXq.ok) return rXq;
            const rMk = await selectNative("MKDM", cfg.mk);
            if (!rMk.ok) return rMk;
            await delay(500);
            const rCj = await selectNative("XMLXDM", cfg.cj);
            if (!rCj.ok) return rCj;
            await delay(600);
            const rXm = await selectNative("XMDM", cfg.xm);
            if (!rXm.ok) return rXm;
            await delay(600);
            const rRd = await selectNative("RDBZDM", null, { avoidText: "不合格", preferText: "观众", pickFirstValid: true });
            if (!rRd.ok) return rRd;
            await delay(400);

            const hdjfEl = document.querySelector('[data-field="HDJF"] div[data-name="HDJF"]');
            return {
              supported: true,
              ok: true,
              hours: hdjfEl ? norm(hdjfEl.textContent) : "",
              rdbz: rRd.label
            };
          }
        });
        mainResult = execRes && execRes[0] && execRes[0].result;
        if (mainResult && mainResult.supported === false) {
          mainDropdownsOk = false;
        } else if (mainResult && mainResult.ok) {
          mainDropdownsOk = true;
        } else if (mainResult && mainResult.error) {
          throw new Error(mainResult.error);
        }
      } catch (mainErr) {
        if (String(mainErr.message || "").includes("未找到") || String(mainErr.message || "").includes("超时")) {
          throw mainErr;
        }
        mainDropdownsOk = false;
      }
    }

    const res = await sendToPage({
      type: "DEKT_FILL_ENTRY",
      payload: {
        skipDropdowns: mainDropdownsOk,
        xn: item.xn,
        xq: item.xq,
        mk: item.mk,
        cj: item.cj,
        xm: item.xm,
        date: item.date,
        desc: item.desc.trim(),
        remark: item.remark || "",
        preferRdbz: "观众",
        files: (item.files || []).map((f) => ({ name: f.name, type: f.type, dataUrl: f.dataUrl }))
      }
    });
    if (!res || !res.ok) throw new Error(res?.error || "填表失败");
    return {
      hours: (mainResult && mainResult.hours) || res.hours || "待确认",
      uploadedCount: res.uploadedCount || 0
    };
  }

  function advanceFromIndex(idx) {
    if (state.queue[idx]) state.queue[idx].status = "done";
    const nextIdx = state.queue.findIndex((x, i) => i > idx && x.status === "pending");
    const anyIdx = nextIdx >= 0 ? nextIdx : state.queue.findIndex((x) => x.status === "pending");
    state.selectedIdx = anyIdx >= 0 ? anyIdx : idx;
    renderQueue();
    return anyIdx;
  }

  async function submitOneItem(item, onStep) {
    if (!item.date) throw new Error("缺少课程开展日期");
    if (!String(item.desc || "").trim()) throw new Error("缺少具体描述（活动名称）");

    const chk = await sendToPage({
      type: "DEKT_CHECK_FILLED",
      payload: {
        desc: item.desc.trim(),
        date: item.date,
        files: (item.files || []).map((f) => ({ name: f.name }))
      }
    });

    let fillInfo = null;
    if (!chk || !chk.filled) {
      if (onStep) onStep("正在填表并上传照片…");
      fillInfo = await fillItemData(item);
    }

    if (state.autoStopRequested) {
      throw new Error("已按你的要求停止（当前条未点击确认）");
    }

    if (onStep) onStep("正在校验并自动提交…");
    const subRes = await sendToPage({
      type: "DEKT_SUBMIT_CURRENT",
      expectFiles: (item.files || []).length
    });
    if (!subRes || !subRes.ok) {
      throw new Error(subRes?.error || "自动提交失败");
    }
    return fillInfo;
  }

  async function runAutoQueue() {
    if (state.autoRunning) return;
    const pendingTotal = state.queue.filter((x) => x.status === "pending").length;
    if (!pendingTotal) {
      toast("当前没有待填（pending）条目");
      return;
    }

    // 优先从当前选中的 pending 条目开始，否则取第一条 pending
    let curIdx =
      state.queue[state.selectedIdx] && state.queue[state.selectedIdx].status === "pending"
        ? state.selectedIdx
        : state.queue.findIndex((x) => x.status === "pending");

    state.autoRunning = true;
    state.autoStopRequested = false;
    let submitted = 0;

    try {
      while (curIdx >= 0 && !state.autoStopRequested) {
        state.selectedIdx = curIdx;
        const item = state.queue[curIdx];
        renderQueue();

        const label = `#${curIdx + 1} ${item.desc || ""}`;
        updateAutoBanner(`全自动提交中（已完成 ${submitted}/${pendingTotal}）`, label, true);

        await submitOneItem(item, (step) => {
          updateAutoBanner(`全自动提交中（已完成 ${submitted}/${pendingTotal}）`, `${label} · ${step}`, true);
        });

        submitted++;
        const nextIdx = advanceFromIndex(curIdx);
        refreshPageStatus();

        if (nextIdx < 0) {
          updateAutoBanner("全部自动提交完成 🎉", `本次共自动提交 ${submitted} 条`, true);
          toast(`全自动提交完成！本次共提交 ${submitted} 条 🎉`, 5000);
          break;
        }
        curIdx = nextIdx;
        // 两条之间等待 4 秒（3–5 秒安全间隔），避免上传/列表刷新未完成导致丢图
        for (let sec = 4; sec >= 1 && !state.autoStopRequested; sec--) {
          updateAutoBanner(
            `全自动提交中（已完成 ${submitted}/${pendingTotal}）`,
            `等待 ${sec} 秒后自动进入 #${curIdx + 1}…`,
            true
          );
          await sleep(1000);
        }
      }

      if (state.autoStopRequested) {
        updateAutoBanner("已暂停全自动提交", `本次已成功提交 ${submitted} 条，可随时继续`, true);
      }
    } catch (err) {
      const idx = state.selectedIdx;
      const name = state.queue[idx]?.desc || "";
      updateAutoBanner("已暂停：遇到需要处理的条目", `#${idx + 1} ${name} → ${err.message}`, true);
      toast(`已暂停于 #${idx + 1}：${err.message}`, 5500);
    } finally {
      state.autoRunning = false;
      state.autoStopRequested = false;
      const runBtn = $("#btnRunAutoQueue");
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.textContent = "全自动连续提交剩余队列";
      }
      renderQueue();
    }
  }

  // ---------- 渲染队列与当前编辑卡片 ----------
  function renderQueue() {
    const doneCount = state.queue.filter((i) => i.status === "done").length;
    const validCount = state.queue.filter((i) => i.status !== "skip").length;
    $("#queueCount").textContent = String(state.queue.length);
    $("#progressText").textContent = `${doneCount} / ${validCount}（总 ${state.queue.length}）`;
    updateAiButtonState();

    const listEl = $("#queueList");
    listEl.innerHTML = "";
    state.queue.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = `q-item ${idx === state.selectedIdx ? "active" : ""} ${item.status}`;
      const thumbSrc = item.files?.[0]?.dataUrl || "";
      const tagClass =
        item.status === "done"
          ? "tag-done"
          : item.status === "skip"
          ? "tag-skip"
          : item.dupWarn
          ? "tag-dup"
          : !item.date
          ? "tag-warn"
          : "tag-pending";
      const tagText =
        item.status === "done"
          ? "已提交"
          : item.status === "skip"
          ? "已跳过"
          : item.dupWarn
          ? "疑似重复"
          : !item.date
          ? "缺日期"
          : "待填";

      row.innerHTML = `
        ${thumbSrc ? `<img class="q-thumb" src="${thumbSrc}" />` : `<div class="q-thumb"></div>`}
        <div class="q-main">
          <div class="q-title">${escapeHtml(item.desc || "(待填写活动名称)")}</div>
          <div class="q-sub">${escapeHtml(item.date || "无日期")} · ${escapeHtml(item.xm || "")}</div>
        </div>
        <span class="tag ${tagClass}">${tagText}</span>
      `;
      row.addEventListener("click", () => {
        state.selectedIdx = idx;
        renderQueue();
      });
      listEl.appendChild(row);
    });

    renderCurrentCard();
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function optionsHtml(arr, selected) {
    return arr
      .map((v) => `<option value="${escapeHtml(v)}" ${v === selected ? "selected" : ""}>${escapeHtml(v)}</option>`)
      .join("");
  }

  function renderCurrentCard() {
    const box = $("#currentCard");
    const item = state.queue[state.selectedIdx];
    if (!item) {
      box.innerHTML = `
        <div class="empty-state">
          <p>${state.queue.length ? "请选择一条记录" : "队列为空"}</p>
          <p class="muted">切换到「添加/识别」上传活动照片，或导入 JSON 清单</p>
        </div>
      `;
      return;
    }

    const mkList = Object.keys(CATS);
    const curMk = CATS[item.mk] ? item.mk : mkList[0];
    const cjList = Object.keys(CATS[curMk]);
    const curCj = CATS[curMk][item.cj] ? item.cj : cjList[0];
    const xmList = CATS[curMk][curCj] || [];
    const curXm = xmList.includes(item.xm) ? item.xm : xmList[0] || "";
    item.mk = curMk;
    item.cj = curCj;
    item.xm = curXm;

    const thumbs = (item.files || [])
      .map((f) => `<img class="thumb" src="${f.dataUrl}" title="${escapeHtml(f.name)}" />`)
      .join("");

    box.innerHTML = `
      <div class="card-head">
        <h3>当前条目 #${state.selectedIdx + 1}</h3>
        <span class="muted" style="font-size:11px;">日期来源：${escapeHtml(item.dateSrc || "手动")}</span>
      </div>
      ${item.dupWarn ? `<div class="tag tag-dup" style="display:block;margin-bottom:8px;padding:4px 8px;border-radius:7px;">${escapeHtml(item.dupWarn)}</div>` : ""}
      ${thumbs ? `<div class="thumb-row">${thumbs}</div>` : `<div class="muted" style="font-size:11px;margin-bottom:6px;">暂未绑定照片（可点下方按钮补充，或直接拖拽照片到此卡片）</div>`}
      <div class="btn-row" style="margin-top:0;margin-bottom:8px;">
        <button id="btnAttachToCur" class="btn btn-sm">+ 补充/更换此条照片</button>
        <input type="file" id="curPhotoInput" accept="image/*" multiple hidden />
      </div>
      <div class="grid-2">
        <label class="field">
          <span>学年</span>
          <select id="curXn">${optionsHtml(["2024-2025学年", "2025-2026学年", "2026-2027学年", "2027-2028学年"], item.xn)}</select>
        </label>
        <label class="field">
          <span>学期</span>
          <select id="curXq">${optionsHtml(["第一学期", "第二学期", "不分学期"], item.xq)}</select>
        </label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>课程模块</span>
          <select id="curMk">${optionsHtml(mkList, curMk)}</select>
        </label>
        <label class="field">
          <span>所属层级</span>
          <select id="curCj">${optionsHtml(cjList, curCj)}</select>
        </label>
      </div>
      <label class="field">
        <span>项目</span>
        <select id="curXm">${optionsHtml(xmList, curXm)}</select>
      </label>
      <label class="field">
        <span>课程开展日期（YYYY-MM-DD）</span>
        <input id="curDate" type="date" value="${escapeHtml(item.date)}" />
      </label>
      <label class="field">
        <span>具体描述（活动名称）</span>
        <textarea id="curDesc" rows="2">${escapeHtml(item.desc)}</textarea>
      </label>
      <div class="btn-row">
        <button id="btnFillCurrent" class="btn btn-primary">填好此条并上传照片</button>
        <button id="btnDoneNext" class="btn btn-success">已手动提交 → 下一条</button>
      </div>
      <div class="btn-row">
        <button id="btnAutoSubmitNext" class="btn btn-auto" style="flex:1;" title="提交当前条并自动进入下一条，无需手动点确认（连跑全部请点上方「全自动连续提交剩余队列」）">自动提交本条并下一条</button>
        <button id="btnSkipCurrent" class="btn btn-sm">${item.status === "skip" ? "取消跳过" : "跳过"}</button>
        <button id="btnAiOne" class="btn btn-sm" ${state.aiConfig.baseUrl && state.aiConfig.model && item.files?.length ? "" : "disabled"}>AI 识别</button>
      </div>
    `;

    $("#curXn").addEventListener("change", (e) => { item.xn = e.target.value; });
    $("#curXq").addEventListener("change", (e) => { item.xq = e.target.value; });
    $("#curMk").addEventListener("change", (e) => {
      item.mk = e.target.value;
      const firstCj = Object.keys(CATS[item.mk])[0];
      item.cj = firstCj;
      item.xm = CATS[item.mk][firstCj][0] || "";
      renderCurrentCard();
    });
    $("#curCj").addEventListener("change", (e) => {
      item.cj = e.target.value;
      item.xm = CATS[item.mk][item.cj][0] || "";
      renderCurrentCard();
    });
    $("#curXm").addEventListener("change", (e) => { item.xm = e.target.value; renderQueue(); });
    $("#curDate").addEventListener("change", (e) => {
      item.date = e.target.value;
      item.dateSrc = "手动填写";
      const yt = window.inferAcademicYearTerm(item.date);
      if (yt.xn) item.xn = yt.xn;
      if (yt.xq) item.xq = yt.xq;
      renderQueue();
    });
    $("#curDesc").addEventListener("input", (e) => {
      item.desc = e.target.value;
    });

    const attachFiles = async (fileList) => {
      const imgs = Array.from(fileList || []).filter((f) => f.type.startsWith("image/"));
      if (!imgs.length) return;
      const added = [];
      for (const f of imgs) {
        if (f.size > 5 * 1024 * 1024) {
          toast(`${f.name} 超过 5MB，已跳过`);
          continue;
        }
        const buf = await f.arrayBuffer();
        const sha256 = await M.sha256Hex(buf);
        const dataUrl = await M.fileToDataUrl(f);
        added.push({ name: f.name, type: f.type || "image/jpeg", dataUrl, sha256, dhash: null });
      }
      if (added.length) {
        item.files = (item.files || []).concat(added);
        renderQueue();
        toast(`已为当前条目绑定 ${added.length} 张照片`);
      }
    };
    $("#btnAttachToCur").addEventListener("click", () => $("#curPhotoInput").click());
    $("#curPhotoInput").addEventListener("change", (e) => {
      attachFiles(e.target.files);
      e.target.value = "";
    });
    box.ondragover = (e) => { e.preventDefault(); box.style.borderColor = "#2563eb"; };
    box.ondragleave = () => { box.style.borderColor = ""; };
    box.ondrop = (e) => {
      e.preventDefault();
      box.style.borderColor = "";
      attachFiles(e.dataTransfer.files);
    };

    $("#btnFillCurrent").addEventListener("click", async () => {
      $("#btnFillCurrent").disabled = true;
      $("#btnFillCurrent").textContent = "填写中…";
      try {
        const res = await fillItemData(item);
        toast(`已填好！获得学时：${res.hours}，附件 ${res.uploadedCount} 个，请手动点「确认」`, 4200);
        refreshPageStatus();
      } catch (e) {
        toast(e.message, 4200);
      } finally {
        const curFill = $("#btnFillCurrent");
        if (curFill) {
          curFill.disabled = false;
          curFill.textContent = "填好此条并上传照片";
        }
      }
    });

    $("#btnDoneNext").addEventListener("click", () => {
      const anyIdx = advanceFromIndex(state.selectedIdx);
      if (anyIdx < 0) toast("所有待填条目已全部完成！🎉", 3500);
    });

    $("#btnAutoSubmitNext").addEventListener("click", async () => {
      const btn = $("#btnAutoSubmitNext");
      btn.disabled = true;
      const curFill = $("#btnFillCurrent");
      if (curFill) curFill.disabled = true;
      btn.textContent = "校验并自动提交中…";
      try {
        const fillInfo = await submitOneItem(item, (step) => {
          const b = $("#btnAutoSubmitNext");
          if (b) b.textContent = step;
        });
        const anyIdx = advanceFromIndex(state.selectedIdx);
        refreshPageStatus();
        if (anyIdx < 0) {
          toast("已自动提交最后一条，全部待填条目已完成！🎉", 4200);
        } else {
          toast(
            `已自动提交${fillInfo ? `（${fillInfo.hours}，附件 ${fillInfo.uploadedCount} 个）` : ""}，已切到下一条！`,
            3600
          );
        }
      } catch (e) {
        toast(e.message, 4500);
      } finally {
        const curBtn = $("#btnAutoSubmitNext");
        if (curBtn) {
          curBtn.disabled = false;
          curBtn.textContent = "自动提交本条并下一条";
        }
        const fBtn = $("#btnFillCurrent");
        if (fBtn) fBtn.disabled = false;
      }
    });

    $("#btnSkipCurrent").addEventListener("click", () => {
      item.status = item.status === "skip" ? "pending" : "skip";
      renderQueue();
    });

    $("#btnAiOne").addEventListener("click", async () => {
      $("#btnAiOne").disabled = true;
      $("#btnAiOne").textContent = "识别中…";
      try {
        await recognizeItemWithAi(item);
        renderQueue();
        toast("AI 识别完成");
      } catch (e) {
        toast(e.message, 3500);
      } finally {
        renderCurrentCard();
      }
    });
  }

  // ---------- 事件绑定 ----------
  $("#btnRunAutoQueue").addEventListener("click", () => {
    runAutoQueue();
  });

  $("#btnStopAuto").addEventListener("click", () => {
    if (state.autoRunning) {
      state.autoStopRequested = true;
      updateAutoBanner("正在停止…", "将在当前步骤安全结束（不会继续点下一条确认）", true);
    } else {
      updateAutoBanner("", "", false);
    }
  });

  $("#btnRefreshPage").addEventListener("click", () => {
    refreshPageStatus();
    if (state.queue.length) checkHistoryDuplicates(false);
  });

  $("#btnCheckDup").addEventListener("click", () => checkHistoryDuplicates(false));

  $("#btnClearQueue").addEventListener("click", () => {
    state.queue = [];
    state.selectedIdx = -1;
    renderQueue();
    toast("已清空队列");
  });

  $("#btnExportJson").addEventListener("click", () => {
    const clean = state.queue.map(({ files, ...rest }) => ({
      ...rest,
      photoNames: (files || []).map((f) => f.name)
    }));
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dekt_queue.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  $("#btnBatchMatch").addEventListener("click", () => {
    if (!state.queue.length) {
      toast("队列为空，请先导入清单或添加照片");
      return;
    }
    $("#matchPhotosInput").click();
  });

  $("#matchPhotosInput").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    toast(`正在为队列自动匹配 ${files.length} 张照片…`, 4000);

    const byName = new Map();
    for (const f of files) {
      byName.set(f.name.toLowerCase(), f);
    }

    let matchedItems = 0;
    let matchedPhotos = 0;
    for (const item of state.queue) {
      const names = Array.isArray(item.photoNames) ? item.photoNames : [];
      if (!names.length) continue;

      const existingNames = new Set((item.files || []).map((x) => (x.name || "").toLowerCase()));
      let hitAny = false;
      for (const pn of names) {
        const key = String(pn || "").toLowerCase();
        if (existingNames.has(key)) continue;
        const fileObj = byName.get(key);
        if (!fileObj) continue;
        if (fileObj.size > 5 * 1024 * 1024) continue;
        const buf = await fileObj.arrayBuffer();
        const sha256 = await M.sha256Hex(buf);
        const dataUrl = await M.fileToDataUrl(fileObj);
        item.files = item.files || [];
        item.files.push({ name: fileObj.name, type: fileObj.type || "image/jpeg", dataUrl, sha256, dhash: null });
        existingNames.add(key);
        matchedPhotos++;
        hitAny = true;
      }
      if (hitAny) matchedItems++;
    }

    renderQueue();
    e.target.value = "";
    if (matchedPhotos > 0) {
      toast(`自动匹配成功：${matchedItems} 条记录绑定了 ${matchedPhotos} 张照片！`, 4000);
    } else {
      toast("未找到文件名匹配的条目，请确认选择的是原照片文件夹且清单含 photoNames", 4200);
    }
  });

  $("#btnImportJson").addEventListener("click", () => $("#jsonInput").click());
  $("#jsonInput").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      const arr = JSON.parse(text);
      if (!Array.isArray(arr)) throw new Error("JSON 必须是数组格式");
      let withPhotoHints = 0;
      arr.forEach((it) => {
        const photoNames = Array.isArray(it.photoNames) ? it.photoNames : [];
        if (photoNames.length) withPhotoHints++;
        state.queue.push({
          id: genId(),
          status: it.status || (it.date ? "pending" : "skip"),
          desc: it.desc || "",
          date: it.date || "",
          dateSrc: it.date_src || it.dateSrc || "清单导入",
          xn: it.xn || "2025-2026学年",
          xq: it.xq || "第一学期",
          mk: it.mk || "立德修为类",
          cj: it.cj || "基础类",
          xm: it.xm || "其他主题教育活动",
          remark: it.remark || "",
          dupWarn: "",
          photoNames,
          files: []
        });
      });
      if (state.selectedIdx < 0 && state.queue.length) state.selectedIdx = 0;
      renderQueue();
      switchTab("queue");
      toast(
        withPhotoHints > 0
          ? `已导入 ${arr.length} 条清单，点击顶部「匹配照片」一键全选原图即可自动绑定！`
          : `已导入 ${arr.length} 条清单（该清单不含文件名，需手动补充照片）`,
        4500
      );
    } catch (err) {
      toast("导入失败：" + err.message, 3500);
    }
    e.target.value = "";
  });

  $("#btnPickPhotos").addEventListener("click", () => $("#photoInput").click());
  $("#photoInput").addEventListener("change", (e) => {
    handlePhotoFiles(e.target.files);
    e.target.value = "";
  });

  const dz = $("#dropzone");
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("drag"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("drag");
    handlePhotoFiles(e.dataTransfer.files);
  });

  $("#btnAddManual").addEventListener("click", () => {
    state.queue.push({
      id: genId(),
      status: "pending",
      desc: "",
      date: "",
      dateSrc: "手动",
      xn: "2025-2026学年",
      xq: "第一学期",
      mk: "立德修为类",
      cj: "基础类",
      xm: "其他主题教育活动",
      remark: "",
      dupWarn: "",
      files: []
    });
    state.selectedIdx = state.queue.length - 1;
    renderQueue();
    switchTab("queue");
  });

  $("#btnRunAiAll").addEventListener("click", async () => {
    const targets = state.queue.filter((i) => i.files && i.files.length > 0 && i.status !== "done");
    if (!targets.length) {
      toast("没有可识别的照片条目");
      return;
    }
    $("#btnRunAiAll").disabled = true;
    let ok = 0;
    for (let i = 0; i < targets.length; i++) {
      toast(`AI 识别中 (${i + 1}/${targets.length})…`, 8000);
      try {
        await recognizeItemWithAi(targets[i]);
        ok++;
      } catch (e) {
        toast(`第 ${i + 1} 张失败：${e.message}`, 3500);
      }
      renderQueue();
    }
    updateAiButtonState();
    toast(`AI 识别完成：成功 ${ok}/${targets.length} 条`, 3500);
  });

  $("#btnSaveTargetUrl").addEventListener("click", async () => {
    const raw = $("#targetUrlPrefix").value.trim();
    if (!raw) {
      $("#targetSaveStatus").textContent = "请填写系统 URL 前缀。";
      return;
    }
    try {
      const u = new URL(raw);
      const origin = u.origin + "/*";
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) {
        $("#targetSaveStatus").textContent = "未授予站点访问权限，扩展无法读写目标页面。";
        return;
      }
      state.targetUrlPrefix = raw.endsWith("/") ? raw : raw + "/";
      $("#targetUrlPrefix").value = state.targetUrlPrefix;
      await chrome.storage.local.set({ dekt_target_url: state.targetUrlPrefix });
      $("#targetSaveStatus").textContent = "已保存并授权，可刷新目标页面后使用。";
      refreshPageStatus();
      toast("目标系统地址已保存并授权");
    } catch (e) {
      $("#targetSaveStatus").textContent = "URL 格式有误，请以 https:// 开头。";
    }
  });

  $("#btnSaveAi").addEventListener("click", async () => {
    const baseUrl = $("#aiBaseUrl").value.trim();
    const apiKey = $("#aiApiKey").value.trim();
    const model = $("#aiModel").value.trim();
    if (baseUrl) {
      try {
        const origin = new URL(baseUrl).origin + "/*";
        const granted = await chrome.permissions.request({ origins: [origin] });
        if (!granted) {
          $("#aiSaveStatus").textContent = "未授予域名访问权限，AI 接口将无法请求。";
          return;
        }
      } catch (e) {
        $("#aiSaveStatus").textContent = "Base URL 格式有误。";
        return;
      }
    }
    state.aiConfig = { baseUrl, apiKey, model };
    await chrome.storage.local.set({ dekt_ai_config: state.aiConfig });
    updateAiButtonState();
    $("#aiSaveStatus").textContent = "已保存到本地浏览器（不会上传给任何人）。";
    toast("AI 配置已保存");
  });

  $("#btnClearAi").addEventListener("click", async () => {
    state.aiConfig = { baseUrl: "", apiKey: "", model: "" };
    await chrome.storage.local.remove(["dekt_ai_config"]);
    $("#aiBaseUrl").value = "";
    $("#aiApiKey").value = "";
    $("#aiModel").value = "";
    updateAiButtonState();
    $("#aiSaveStatus").textContent = "已清除本地 AI 配置。";
  });

  // 初始化
  loadAiConfig();
  refreshPageStatus();
  renderQueue();
})();
