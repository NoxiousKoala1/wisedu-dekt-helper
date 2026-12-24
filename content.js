// 金智二课学时申报助手 (Wisedu EMAP DEKT Helper) - Content Script
// 运行于用户在「设置」中授权的目标 EMAP 第二课堂系统页面
// 支持半自动（填好停在确认前）与显式触发的自动提交模式

(function () {
  if (window.__DEKT_HELPER_LOADED__) return;
  window.__DEKT_HELPER_LOADED__ = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function norm(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function fireMouseClick(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    };
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.dispatchEvent(new MouseEvent("click", opts));
  }

  function isVisible(el) {
    if (!el) return false;
    const st = window.getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  async function waitFor(fn, timeout = 8000, interval = 120) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const val = fn();
      if (val) return val;
      await sleep(interval);
    }
    return null;
  }

  function getFormRoot() {
    return document.querySelector('#dekt-hdsb-hdsbform');
  }

  async function ensureModalOpen() {
    let form = getFormRoot();
    if (form && isVisible(form)) return form;

    const addBtn = document.querySelector('a#hdxx-hd-add[data-action="活动新增"]');
    if (!addBtn) {
      throw new Error("未找到「申报」按钮，请确认当前在 #/cyxssb（参与学时申报）页面。");
    }
    fireMouseClick(addBtn);
    form = await waitFor(() => {
      const f = getFormRoot();
      return f && isVisible(f) ? f : null;
    }, 8000);
    if (!form) {
      throw new Error("已点击「申报」，但未检测到「学时申报表」弹窗打开。");
    }
    // 等候初始字典加载完成
    await sleep(600);
    return form;
  }

  function getCombo(field) {
    return document.querySelector(`[data-field="${field}"] div[data-name="${field}"][role="combobox"]`);
  }

  function getComboDisplayText(combo) {
    if (!combo) return "";
    const content = combo.querySelector('[id^="dropdownlistContent"]') || combo.querySelector('.jqx-dropdownlist-content');
    return norm(content ? content.textContent : combo.textContent);
  }

  function findPopupForCombo(combo) {
    const listBoxId = combo.getAttribute("aria-owns");
    if (listBoxId) {
      const lb = document.getElementById(listBoxId);
      if (lb && isVisible(lb)) {
        // 关键修复：jQWidgets 的 #listBoxjqxWidget* 直接挂载在 <body> 下，
        // 绝对不能回退到 lb.parentElement（那会变成 document.body！）
        return { lb, container: lb };
      }
    }
    // 兜底：查找当前挂在 body 下的可见 jqx-popup 所在外层
    const popups = Array.from(document.querySelectorAll('body > div[id^="listBoxjqxWidget"], .jqx-listbox-container')).filter(isVisible);
    if (popups.length > 0) {
      const container = popups[popups.length - 1];
      return { lb: container, container };
    }
    return null;
  }

  async function selectJqxOption(field, targetText, opts = {}) {
    const { avoidText = null, preferText = null, pickFirstValid = false, timeout = 8000 } = opts;
    const combo = await waitFor(() => getCombo(field), timeout);
    if (!combo) throw new Error(`未找到字段控件: ${field}`);

    const strip = (s) => String(s || "").replace(/[\s•·\-—_（）()“”"‘’'、，,。.]/g, "");
    const isTargetMatch = (actual, want) => {
      const a = norm(actual);
      const w = norm(want);
      if (!a || !w || a === "请选择...") return false;
      return a === w || strip(a) === strip(w) || a.includes(w) || w.includes(a);
    };

    const cur = getComboDisplayText(combo);
    if (targetText && isTargetMatch(cur, targetText)) {
      return cur;
    }

    // 先按 Esc 关掉残留弹窗，避免多个下拉框重叠错位
    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape", keyCode: 27 }));
    await sleep(160);

    // 仅当 combobox 不在可视区时才滚动外层页面（绝不对下拉项调 scrollIntoView！）
    const cr = combo.getBoundingClientRect();
    if (cr.top < 40 || cr.bottom > window.innerHeight - 40) {
      combo.scrollIntoView({ block: "center", behavior: "instant" });
      await sleep(100);
    }

    const arrow = combo.querySelector('[id^="dropdownlistArrow"], .jqx-icon-arrow-down');
    fireMouseClick(arrow || combo);

    let popup = await waitFor(() => findPopupForCombo(combo), 2500);
    if (!popup) {
      fireMouseClick(combo);
      popup = await waitFor(() => findPopupForCombo(combo), 3500);
    }
    if (!popup) throw new Error(`字段 ${field} 下拉列表未展开`);

    // 等待下拉展开动画完全静止
    let prevRect = "";
    for (let i = 0; i < 10; i++) {
      await sleep(80);
      const r = popup.lb.getBoundingClientRect();
      const key = `${Math.round(r.top)}:${Math.round(r.height)}`;
      if (key === prevRect && r.height > 20) break;
      prevRect = key;
    }

    const findOption = () => {
      const candidates = Array.from(
        popup.lb.querySelectorAll('[role="option"].jqx-listitem-element, [role="option"]')
      ).filter((el) => {
        const t = norm(el.textContent);
        return t && t !== "请选择..." && isVisible(el);
      });
      if (!candidates.length) return null;

      if (pickFirstValid) {
        const validList = candidates.filter((el) => {
          const t = norm(el.textContent);
          return !(avoidText && t.includes(avoidText));
        });
        if (preferText && validList.length) {
          const preferred = validList.find((el) => norm(el.textContent).includes(preferText));
          if (preferred) return preferred;
          // 次优匹配常见同类身份词
          const alt = validList.find((el) => /参与|听众|参加|合格/.test(norm(el.textContent)));
          if (alt) return alt;
        }
        return validList[0] || candidates[0];
      }

      const want = norm(targetText);
      let hit = candidates.find((el) => norm(el.textContent) === want);
      if (hit) return hit;
      hit = candidates.find((el) => strip(norm(el.textContent)) === strip(want));
      if (hit) return hit;
      hit = candidates.find((el) => {
        const t = norm(el.textContent);
        return t.includes(want) || want.includes(t);
      });
      return hit || null;
    };

    const getSafeBounds = () => {
      const pr = popup.lb.getBoundingClientRect();
      const fi = popup.container.querySelector("input.jqx-listbox-filter-input, input[placeholder*='查找']");
      const safeTop = fi && isVisible(fi) ? fi.getBoundingClientRect().bottom + 2 : pr.top + 1;
      return { safeTop, safeBottom: pr.bottom - 2 };
    };

    const isFullyUnclipped = (el) => {
      const r = el.getBoundingClientRect();
      const { safeTop, safeBottom } = getSafeBounds();
      return r.top >= safeTop - 1 && r.bottom <= safeBottom + 1 && r.height > 10;
    };

    let optionEl = await waitFor(findOption, 1800);

    // 关键修复：绝不对 jqxListBox 选项调用 scrollIntoView() 或改 DOM scrollTop！
    // 若目标项不存在或被顶部「请查找」筛选框遮挡/裁切，改用「请查找」筛选输入让 jQWidgets 自己把选项置顶！
    if ((!optionEl || !isFullyUnclipped(optionEl)) && targetText) {
      const filterInput = popup.container.querySelector("input.jqx-listbox-filter-input, input[placeholder*='查找']");
      if (filterInput && isVisible(filterInput)) {
        filterInput.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(filterInput, targetText);
        filterInput.dispatchEvent(new Event("input", { bubbles: true }));
        filterInput.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "a", keyCode: 65 }));
        filterInput.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(350);
        const filteredHit = await waitFor(() => {
          const el = findOption();
          return el && isFullyUnclipped(el) ? el : el;
        }, 2500);
        if (filteredHit) {
          optionEl = filteredHit;
        }
      }
    }

    if (!optionEl) {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape", keyCode: 27 }));
      throw new Error(`在「${field}」中未找到匹配项: ${targetText || "(有效认定标准)"}`);
    }

    // 计算未被筛选框遮挡的准确点击坐标，只点一次！
    const { safeTop, safeBottom } = getSafeBounds();
    const r = optionEl.getBoundingClientRect();
    const clickY = Math.min(safeBottom - 4, Math.max(safeTop + 4, r.top + r.height / 2));
    const clickX = r.left + Math.min(60, r.width / 2);
    const optsEvt = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: clickX,
      clientY: clickY
    };
    optionEl.dispatchEvent(new MouseEvent("mousemove", optsEvt));
    await sleep(40);
    optionEl.dispatchEvent(new MouseEvent("mousedown", optsEvt));
    optionEl.dispatchEvent(new MouseEvent("mouseup", optsEvt));
    optionEl.dispatchEvent(new MouseEvent("click", optsEvt));
    await sleep(140);

    // 若 jQWidgets 弹窗仍未自动收起，补一次 Esc 关闭以免遮挡下一项
    if (isVisible(popup.lb)) {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape", keyCode: 27 }));
      await sleep(120);
    }

    const matched = await waitFor(() => {
      const now = getComboDisplayText(combo);
      if (!now || now === "请选择...") return false;
      if (pickFirstValid) return !(avoidText && now.includes(avoidText));
      return isTargetMatch(now, targetText);
    }, 3000);

    if (!matched) {
      throw new Error(`「${field}」选中结果不匹配（期望: ${targetText}，实际: ${getComboDisplayText(combo)}）`);
    }
    return matched;
  }

  async function setDateInput(dateStr) {
    const input = await waitFor(
      () => document.querySelector('[data-field="HDRQ"] input[bh-form-role="dateTimeInput"]'),
      5000
    );
    if (!input) throw new Error("未找到「课程开展日期」输入框");
    input.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    nativeSetter.call(input, dateStr);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", keyCode: 13 }));
    input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter", keyCode: 13 }));
    input.blur();
    await sleep(120);
  }

  async function setTextarea(field, text) {
    const ta = await waitFor(
      () => document.querySelector(`[data-field="${field}"] textarea[name="${field}"]`),
      5000
    );
    if (!ta) throw new Error(`未找到文本域: ${field}`);
    ta.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    nativeSetter.call(ta, text || "");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
    ta.blur();
    await sleep(80);
  }

  function dataUrlToFile(dataUrl, filename, mimeType) {
    const arr = dataUrl.split(",");
    const mime = mimeType || (arr[0].match(/:(.*?);/) || [])[1] || "image/jpeg";
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) u8arr[n] = bstr.charCodeAt(n);
    return new File([u8arr], filename, { type: mime });
  }

  async function uploadAttachments(filesPayload) {
    if (!filesPayload || !filesPayload.length) return 0;
    const input = await waitFor(
      () => document.querySelector('[data-field="ZZCL"] input[type="file"][emap-role="upload-input"]'),
      5000
    );
    if (!input) throw new Error("未找到「佐证材料」上传控件");

    const listEl = document.querySelector('[data-field="ZZCL"] div.emap-upload-list-container[emap-role="upload-list"]');
    const beforeCount = listEl ? listEl.children.length : 0;

    const dt = new DataTransfer();
    for (const f of filesPayload) {
      dt.items.add(dataUrlToFile(f.dataUrl, f.name, f.type));
    }
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    // 等待上传列表项出现（最长 25 秒），且确保没有「上传中」状态并额外等待 3.5 秒确保服务端保存完成
    const expected = beforeCount + filesPayload.length;
    await waitFor(() => listEl && listEl.children.length >= expected, 25000, 250);
    await waitFor(() => {
      if (!listEl) return true;
      const txt = norm(listEl.textContent);
      return !/上传中|loading|处理中/.test(txt);
    }, 15000, 300);
    // 额外缓冲 3.5 秒（3–5s 区间），确保 uploadTempFileAsAttachment.do 与缩略图彻底落盘
    await sleep(3500);
    return listEl ? Math.max(0, listEl.children.length - beforeCount) : filesPayload.length;
  }

  async function fetchExistingRecords() {
    // 1) 根据当前页面路径动态推导列表接口地址（避免硬编码特定学校路径）
    try {
      const m = /^(\/xsfw\/sys\/[^/]+)/.exec(location.pathname || "");
      const basePath = m ? m[1] : "";
      if (!basePath) throw new Error("无法推导系统路径");
      const resp = await fetch(
        `${basePath}/modules/cyxssb/cxhdrdxx.do`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
          body: "pageNumber=1&pageSize=200"
        }
      );
      if (resp.ok) {
        const json = await resp.json();
        const rows = json?.datas?.cxhdrdxx?.rows;
        if (Array.isArray(rows)) {
          return {
            source: "api",
            records: rows.map((r) => ({
              xn: r.XN_DISPLAY || r.XN || "",
              xq: r.XQ_DISPLAY || r.XQ || "",
              mk: r.MKNR || "",
              cj: r.XMLXDM_DISPLAY || r.XMLXDM || "",
              xm: r.XMNR || "",
              date: (r.HDRQ || "").slice(0, 10),
              hours: r.HDJF ?? "",
              status: r.SHZT_DISPLAY || r.SHZT || ""
            }))
          };
        }
      }
    } catch (e) {
      // 回退到 DOM 读取
    }

    // 2) 回退：读取当前表格 DOM 行
    const rows = [];
    document.querySelectorAll("#dekt-hdxx-table tbody tr").forEach((tr) => {
      const text = norm(tr.textContent);
      const dateMatch = /(20\d{2}-\d{2}-\d{2})/.exec(text);
      if (text) {
        rows.push({
          raw: text,
          date: dateMatch ? dateMatch[1] : "",
          xm: "",
          status: ""
        });
      }
    });
    return { source: "dom", records: rows };
  }

  async function fillEntry(payload) {
    await ensureModalOpen();
    const log = [];

    let rdbz = "";
    if (!payload.skipDropdowns) {
      // 1. 学年
      const xn = await selectJqxOption("XN", payload.xn);
      log.push(`学年: ${xn}`);
      await sleep(150);

      // 2. 学期
      const xq = await selectJqxOption("XQ", payload.xq);
      log.push(`学期: ${xq}`);
      await sleep(150);

      // 3. 课程模块（触发 getXmcj.do）
      const mk = await selectJqxOption("MKDM", payload.mk);
      log.push(`课程模块: ${mk}`);
      await sleep(500);

      // 4. 所属层级（触发 getMkXM.do）
      const cj = await selectJqxOption("XMLXDM", payload.cj);
      log.push(`所属层级: ${cj}`);
      await sleep(600);

      // 5. 项目（触发 getMkxmRdbz.do）
      const xm = await selectJqxOption("XMDM", payload.xm);
      log.push(`项目: ${xm}`);
      await sleep(600);

      // 6. 认定标准（优先选「观众」一类，其次非「不合格」有效项，触发 getHdjfByRdbz.do）
      rdbz = await selectJqxOption("RDBZDM", payload.rdbz || null, {
        avoidText: "不合格",
        preferText: payload.preferRdbz || "观众",
        pickFirstValid: !payload.rdbz
      });
      log.push(`认定标准: ${rdbz}`);
      await sleep(350);
    }

    // 读取自动获得的学时
    const hdjfEl = document.querySelector('[data-field="HDJF"] div[data-name="HDJF"]');
    const hours = hdjfEl ? norm(hdjfEl.textContent) : "";

    // 7. 课程开展日期
    await setDateInput(payload.date);
    log.push(`日期: ${payload.date}`);

    // 8. 具体描述
    await setTextarea("JTMS", payload.desc);
    log.push(`描述长度: ${(payload.desc || "").length}`);

    // 9. 备注（可选）
    if (payload.remark) {
      await setTextarea("BZ", payload.remark);
    }

    // 10. 佐证材料上传（可选）
    let uploadedCount = 0;
    if (payload.files && payload.files.length > 0) {
      uploadedCount = await uploadAttachments(payload.files);
      log.push(`上传附件: ${uploadedCount}/${payload.files.length}`);
    }

    // 高亮一下「确认」按钮提醒用户手动核对提交（绝不自动点击！）
    const confirmBtn = document.querySelector('a[data-action="活动申报确认"]');
    if (confirmBtn) {
      confirmBtn.style.outline = "3px solid #22c55e";
      confirmBtn.style.outlineOffset = "2px";
      confirmBtn.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }

    return { ok: true, hours, rdbz, uploadedCount, log };
  }

  async function checkAlreadyFilled(payload) {
    const form = getFormRoot();
    if (!form || !isVisible(form)) return false;
    const descEl = document.querySelector('[data-field="JTMS"] textarea[name="JTMS"]');
    const dateEl = document.querySelector('[data-field="HDRQ"] input[bh-form-role="dateTimeInput"]');
    const descMatch = descEl && norm(descEl.value) === norm(payload.desc);
    const dateMatch = dateEl && norm(dateEl.value) === norm(payload.date);
    const listEl = document.querySelector('[data-field="ZZCL"] div.emap-upload-list-container[emap-role="upload-list"]');
    const fileCount = listEl ? listEl.children.length : 0;
    const expectedFiles = (payload.files || []).length;
    const filesOk = expectedFiles === 0 || fileCount >= expectedFiles;
    const requiredOk = ["XN", "XQ", "MKDM", "XMLXDM", "XMDM", "RDBZDM"].every((f) => {
      const t = getComboDisplayText(getCombo(f));
      return t && t !== "请选择...";
    });
    return !!(descMatch && dateMatch && filesOk && requiredOk);
  }

  async function submitCurrentModal(expectFiles = 0) {
    const form = getFormRoot();
    if (!form || !isVisible(form)) {
      throw new Error("当前「学时申报表」弹窗未打开，无法提交");
    }

    // 提交前严格核验必填字段与附件数量
    const missing = [];
    ["XN", "XQ", "MKDM", "XMLXDM", "XMDM", "RDBZDM"].forEach((f) => {
      const t = getComboDisplayText(getCombo(f));
      if (!t || t === "请选择...") missing.push(f);
    });
    const dateEl = document.querySelector('[data-field="HDRQ"] input[bh-form-role="dateTimeInput"]');
    const descEl = document.querySelector('[data-field="JTMS"] textarea[name="JTMS"]');
    if (!dateEl || !norm(dateEl.value)) missing.push("课程开展日期");
    if (!descEl || !norm(descEl.value)) missing.push("具体描述");
    if (missing.length) {
      throw new Error(`必填项未完成，已取消自动提交：${missing.join("、")}`);
    }

    if (expectFiles > 0) {
      const listEl = document.querySelector('[data-field="ZZCL"] div.emap-upload-list-container[emap-role="upload-list"]');
      const count = listEl ? listEl.children.length : 0;
      if (count < expectFiles) {
        throw new Error(`佐证材料未上传完整（已上传 ${count}/${expectFiles}），已取消自动提交`);
      }
      // 等待可能尚未结束的上传请求完成
      await waitFor(() => !/上传中|loading|处理中/.test(norm(listEl ? listEl.textContent : "")), 12000, 300);
      await sleep(1000);
    }

    const confirmBtn = document.querySelector('a[data-action="活动申报确认"]');
    if (!confirmBtn) {
      throw new Error("未找到「确认」提交按钮");
    }
    confirmBtn.style.outline = "";
    fireMouseClick(confirmBtn);

    // 等待弹窗关闭；若出现二次确认框（且非错误/校验提示），自动点击确定
    const start = Date.now();
    while (Date.now() - start < 9000) {
      await sleep(220);
      const curForm = getFormRoot();
      if (!curForm || !isVisible(curForm)) {
        await sleep(350);
        return { ok: true };
      }

      // 检查是否有二次确认弹窗
      const dlgBtns = Array.from(
        document.querySelectorAll(".bh-dialog-btn-primary, .layui-layer-btn0")
      ).filter(isVisible);
      for (const btn of dlgBtns) {
        const container = btn.closest(".bh-dialog-container, .layui-layer, .bh-modal") || btn.parentElement?.parentElement;
        const msg = norm(container ? container.textContent : "");
        if (/失败|错误|重复|不能为空|请填写|请选择|异常|超出/.test(msg)) {
          throw new Error(`提交被页面拦截：${msg.slice(0, 80)}`);
        }
        if (/是否提交|确定提交|确认提交|确定保存|是否确认/.test(msg)) {
          fireMouseClick(btn);
          await sleep(400);
        }
      }
    }

    const errTip = document.querySelector(".bh-form-validate-error, .jqx-validator-error-element, .layui-layer-content, .bh-dialog-content");
    const errMsg = errTip && isVisible(errTip) ? norm(errTip.textContent).slice(0, 100) : "弹窗未关闭，请检查页面提示";
    throw new Error(`自动提交未确认成功：${errMsg}`);
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === "DEKT_PING") {
      sendResponse({
        ok: true,
        url: location.href,
        isCyxssb: location.hash.includes("cyxssb"),
        modalOpen: !!(getFormRoot() && isVisible(getFormRoot()))
      });
      return true;
    }

    if (msg.type === "DEKT_FETCH_HISTORY") {
      fetchExistingRecords()
        .then((res) => sendResponse({ ok: true, ...res }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "DEKT_CHECK_FILLED") {
      checkAlreadyFilled(msg.payload)
        .then((filled) => sendResponse({ ok: true, filled }))
        .catch(() => sendResponse({ ok: true, filled: false }));
      return true;
    }

    if (msg.type === "DEKT_SUBMIT_CURRENT") {
      submitCurrentModal(msg.expectFiles || 0)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "DEKT_FILL_ENTRY") {
      fillEntry(msg.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
  });
})();
