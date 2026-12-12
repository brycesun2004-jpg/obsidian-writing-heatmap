"use strict";

const { MarkdownRenderChild, Modal, Plugin, TFile, editorInfoField } = require("obsidian");
const { ViewPlugin } = require("@codemirror/view");

const FOLDERS = ["2-Insights", "4-output", "5-Review"];
const LITERATURE = "1-Literature";
const INBOX_FOLDER = "0-Inbox";
const INSPIRATION_FOLDER = "0-Inbox/创作灵感";
const TRASH_FOLDER = "7-Trash";
const INSPIRATION_PREVIEW_LIMIT = 5;
const INSPIRATION_PLACEHOLDER = "此刻有什么想表达的？记录当下的感受、见闻和思考……";
const INBOX_TRACKER_VERSION = 2;
const MAX_MOVE_EVENTS = 500;
const NOTE_DATES = ["created", "创建日期", "创建时间", "creation_date", "date", "日期"];
const DATA_FOLDER = "写作统计数据";
const STORAGE_KEY = "local-writing-heatmap-state-v1";
const DATA_HEADER = "\x60\x60\x60writing-heatmap-data\n";
const DATA_FOOTER = "\n\x60\x60\x60\n";
const ID = /^[0-9a-f]{32}$/;
const DATA_FILE = /^(\d{4}-\d{2}-\d{2})--([0-9a-f]{32})(?:\.sync-conflict-[\w-]+)?\.md$/;
const WEEKS = 26;
const ONE_DAY = 86_400_000;
const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});

function dateKey(when = new Date()) {
  const parts = Object.fromEntries(dayFormat.formatToParts(when).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join("-");
}

function shiftDay(day, delta) {
  return new Date(Date.parse(day) + delta * ONE_DAY).toISOString().slice(0, 10);
}

function validDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  return Number.isFinite(Date.parse(day)) && shiftDay(day, 0) === day;
}

function noteFolder(path) {
  if (typeof path === "string" && path.includes("/") &&
      /\.md$/i.test(path) && !/\.sync-conflict-[^/]+\.md$/i.test(path)) {
    return path.split("/")[0];
  }
  return null;
}

function tracked(path) {
  return FOLDERS.includes(noteFolder(path));
}

function noteDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? dateKey(value) : null;
  if (typeof value !== "string") return null;
  const source = value.trim();
  const match = source.match(/^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?=$|[T\s])/);
  if (!match || Number(match[1]) < 1900) return null;
  const [year, month, day] = match.slice(1);
  const written = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
  if (!validDay(written)) return null;
  if (/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(source)) {
    const instant = new Date(source);
    if (Number.isFinite(instant.getTime())) return dateKey(instant);
  }
  return written;
}

function countNotes(files, frontmatterFor, today) {
  const month = today.slice(0, 7);
  const counts = { personal: 0, external: 0, personalUndated: 0, externalUndated: 0 };
  for (const file of files) {
    const folder = noteFolder(file.path);
    const group = folder === LITERATURE ? "external" : FOLDERS.includes(folder) ? "personal" : null;
    if (!group) continue;
    const fields = frontmatterFor(file);
    let day = NOTE_DATES.map((field) => noteDate(fields?.[field])).find(Boolean);
    if (!day && /^5-Review\/1\.Daily review\//i.test(file.path)) {
      const name = file.basename ?? file.path.split("/").pop().slice(0, -3);
      day = validDay(name) && Number(name.slice(0, 4)) >= 1900 ? name : null;
    }
    if (!day) counts[group + "Undated"]++;
    else if (day <= today && day.slice(0, 7) === month) counts[group]++;
  }
  return counts;
}

function visibleText(markdown) {
  // Keep UTF-16 offsets aligned with CodeMirror change ranges.
  const blank = (value) => value.replace(/[^\r\n]/g, " ");
  const lines = markdown.split("\n");
  let inProperties = /^---[ \t\r]*$/.test(lines[0]);
  let fence = null;
  let math = false;
  return lines.map((line, index) => {
    if (inProperties) {
      if (index > 0 && /^(---|\.\.\.)[ \t\r]*$/.test(line)) inProperties = false;
      return blank(line);
    }
    if (fence) {
      const marker = line.match(/^\s{0,3}(\x60{3,}|~{3,})[ \t\r]*$/)?.[1];
      if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null;
      return blank(line);
    }
    if (/^\s*\$\$[ \t\r]*$/.test(line)) {
      math = !math;
      return blank(line);
    }
    if (math) return blank(line);
    fence = line.match(/^\s{0,3}(\x60{3,}|~{3,})/)?.[1];
    return fence ? blank(line) : line;
  }).join("\n")
    .replace(/<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g, blank)
    .replace(/!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|(?=\n|$))/g, blank)
    .replace(/\[\[([^\]|\n]+\|)?([^\]\n]+)\]\]/g,
      (full, target, label) => "  " + blank(target || "") + label + "  ")
    .replace(/(^|\n)[ \t]{0,3}\[[^\]\n]+\]:[^\n]*/g, blank)
    .replace(/\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|(?=\n|$))/g, blank)
    .replace(/<https?:\/\/[^>\s]+>|https?:\/\/[^\s<>\])]+|<\/?[A-Za-z][^<>\n]*?>/gi, blank)
    .replace(/\x60+[^\x60\n]*\x60+|\$\$[^\n]*?\$\$|\$[^\n$]+\$/g, blank)
    .replace(/(^|\n)([ \t]*(?:>[ \t]*)*(?:\d+[.)]|[-+*])[ \t]+(?:\[[ xX]\][ \t]*)?)/g, blank);
}

function tokens(text) {
  const pattern = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}'’])*/gu;
  return Array.from(visibleText(text).matchAll(pattern), ({ index, 0: value }) => ({
    from: index,
    to: index + value.length,
  }));
}

function countEdit(previous, updated, changes) {
  const before = tokens(previous), after = tokens(updated);
  const oldMatched = new Set(), newMatched = new Set();
  const oldRanges = [], newRanges = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (fromA < toA) oldRanges.push([fromA, toA]);
    if (fromB < toB) newRanges.push([fromB, toB]);
  });
  let oldIndex = 0, newIndex = 0;
  // Surviving characters pair tokens across an edit. Typing the other letters
  // of "hello" therefore does not count the same English word five times.
  changes.iterGaps((oldStart, newStart, length) => {
    const offset = newStart - oldStart;
    const oldEnd = oldStart + length;
    while (oldIndex < before.length && newIndex < after.length) {
      const old = before[oldIndex], next = after[newIndex];
      const left = Math.max(old.from, next.from - offset, oldStart);
      const right = Math.min(old.to, next.to - offset, oldEnd);
      if (left < right && !oldMatched.has(oldIndex) && !newMatched.has(newIndex)) {
        oldMatched.add(oldIndex);
        newMatched.add(newIndex);
      }
      const endBefore = old.to, endAfter = next.to - offset;
      if (endBefore > oldEnd && endAfter > oldEnd) break;
      if (endBefore <= endAfter) oldIndex++;
      if (endAfter <= endBefore) newIndex++;
    }
  });
  function touchedUnmatched(list, matched, ranges) {
    let rangeIndex = 0, result = 0;
    for (let index = 0; index < list.length; index++) {
      const token = list[index];
      while (ranges[rangeIndex]?.[1] <= token.from) rangeIndex++;
      if (!matched.has(index) && ranges[rangeIndex]?.[0] < token.to) result++;
    }
    return result;
  }
  return {
    added: touchedUnmatched(after, newMatched, newRanges),
    removed: touchedUnmatched(before, oldMatched, oldRanges),
  };
}

function mergeCounts(target, incoming) {
  for (const [path, counts] of Object.entries(incoming)) {
    const old = target[path] || { added: 0, removed: 0 };
    target[path] = { added: old.added + counts.added, removed: old.removed + counts.removed };
  }
  return target;
}

function decodeLog(text, day, device) {
  const normalized = text.trim();
  if (!normalized.startsWith(DATA_HEADER) || !normalized.endsWith(DATA_FOOTER.trimEnd())) {
    throw new Error("无法识别写作统计文件");
  }
  const log = JSON.parse(normalized.slice(DATA_HEADER.length, -DATA_FOOTER.trimEnd().length));
  if (log.version !== 1 || log.date !== day || log.device !== device ||
      !Number.isSafeInteger(log.sequence) || log.sequence < 1 || !log.notes ||
      typeof log.notes !== "object" || Array.isArray(log.notes)) {
    throw new Error("写作统计文件的日期、设备或格式无效");
  }
  for (const [path, stats] of Object.entries(log.notes)) {
    if (!tracked(path) || !stats || ![stats.added, stats.removed].every(
      (count) => Number.isSafeInteger(count) && count >= 0
    )) throw new Error("写作统计文件含无效条目");
  }
  return log;
}

function encodeLog(log) {
  return DATA_HEADER + JSON.stringify(log, null, 2) + DATA_FOOTER;
}

function applyBatch(content, day, device, batch) {
  const old = content ? decodeLog(content, day, device) : { sequence: 0, notes: {} };
  if (old.sequence >= batch.sequence) return content;
  return encodeLog({
    version: 1, date: day, device, sequence: batch.sequence,
    notes: mergeCounts(old.notes, batch.notes),
  });
}

class WritingLedger {
  constructor(app, changed) {
    this.app = app;
    this.changed = changed;
    const saved = app.loadLocalStorage(STORAGE_KEY);
    if (saved && !ID.test(saved.device)) throw new Error("本机写作统计队列格式无效");
    this.state = saved || {
      device: Array.from(crypto.getRandomValues(new Uint8Array(16)),
        (byte) => byte.toString(16).padStart(2, "0")).join(""),
      sequence: 0, days: {},
    };
    this.save();
    this.schedule(0);
  }

  save() {
    this.app.saveLocalStorage(STORAGE_KEY, this.state);
  }

  add(day, path, counts) {
    if (!counts.added && !counts.removed) return;
    const entry = this.state.days[day] ||= { pending: {}, sending: null };
    mergeCounts(entry.pending, { [path]: counts });
    try {
      this.save();
      this.schedule(700);
    } catch (error) {
      this.error = error;
      this.changed();
      this.schedule(5000);
    }
  }

  schedule(delay) {
    if (this.closed || this.flushing) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
  }

  async write(day, batch) {
    const { vault } = this.app;
    if (!vault.getAbstractFileByPath(DATA_FOLDER)) {
      try {
        await vault.createFolder(DATA_FOLDER);
      } catch (error) {
        if (!vault.getAbstractFileByPath(DATA_FOLDER)) throw error;
      }
    }
    const path = DATA_FOLDER + "/" + day + "--" + this.state.device + ".md";
    const update = (content) => applyBatch(content, day, this.state.device, batch);
    let file = vault.getAbstractFileByPath(path);
    if (!file) {
      try {
        await vault.create(path, update(""));
        return;
      } catch (error) {
        file = vault.getAbstractFileByPath(path);
        if (!file) throw error;
      }
    }
    if (!(file instanceof TFile)) throw new Error("写作统计文件路径已被占用");
    await vault.process(file, update);
  }

  async flush() {
    if (this.flushing || this.closed) return;
    this.flushing = true;
    const previousError = this.error;
    try {
      // Persist the batch before writing the vault. Its sequence makes retries
      // safe if the app closes after the file write but before acknowledgement.
      for (const [day, entry] of Object.entries(this.state.days)) {
        if (this.closed) break;
        if (!entry.sending) {
          entry.sending = { sequence: ++this.state.sequence, notes: entry.pending };
          entry.pending = {};
        }
        this.save();
        await this.write(day, entry.sending);
        entry.sending = null;
        if (!Object.keys(entry.pending).length) delete this.state.days[day];
        this.save();
      }
      this.error = null;
    } catch (error) {
      this.error = error;
      console.error("写作热力图：无法保存计数", error);
    } finally {
      this.flushing = false;
      if (previousError !== this.error) this.changed();
      if (Object.keys(this.state.days).length) this.schedule(this.error ? 15_000 : 100);
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }
}

function editorTracker(plugin) {
  return ViewPlugin.fromClass(class {
    update(update) {
      for (const transaction of update.transactions) {
        if (!transaction.docChanged) continue;
        const path = transaction.startState.field(editorInfoField, false)?.file?.path;
        const sameFile = path === transaction.state.field(editorInfoField, false)?.file?.path;
        const userEdit = ["input.type", "input.paste", "input.drop", "delete"].some(
          (event) => transaction.isUserEvent(event)
        );
        if (!tracked(path) || !sameFile || !userEdit) {
          this.finish();
          continue;
        }
        if (update.view.composing || transaction.isUserEvent("input.type.compose")) {
          if (this.composition?.after !== transaction.startState.doc) this.finish();
          const saved = this.composition;
          this.composition = {
            path,
            before: saved?.before || transaction.startState.doc,
            after: transaction.newDoc,
            changes: saved ? saved.changes.compose(transaction.changes) : transaction.changes,
          };
          // Android IMEs can leave a word in composition until the final input.
          if (!update.view.composing) this.queueFinish();
          continue;
        }
        this.finish();
        plugin.record(path, transaction.startState.doc, transaction.newDoc, transaction.changes);
      }
    }

    queueFinish() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.finish(), 80);
    }

    finish() {
      clearTimeout(this.timer);
      if (!this.composition) return;
      const { path, before, after, changes } = this.composition;
      this.composition = null;
      plugin.record(path, before, after, changes);
    }

    destroy() {
      this.finish();
    }
  }, {
    eventObservers: {
      compositionend() { this.queueFinish(); },
      blur() { this.queueFinish(); },
    },
  });
}

function cssLevel(count) {
  if (count < 1) return 0;
  if (count < 100) return 1;
  if (count < 300) return 2;
  if (count < 700) return 3;
  return 4;
}

function totals(days, today, start) {
  const monthStart = today.slice(0, 7) + "-01";
  const todayWords = days.get(today)?.added || 0;
  let month = 0, streak = 0;
  for (const [day, { added }] of days) {
    if (day >= monthStart && day >= start && day <= today) month += added;
  }
  let day = todayWords > 0 ? today : shiftDay(today, -1);
  while (day >= start && (days.get(day)?.added || 0) > 0) {
    streak++;
    day = shiftDay(day, -1);
  }
  return { todayWords: today >= start ? todayWords : 0, month, streak };
}

const formatNumber = new Intl.NumberFormat("zh-CN");

function addMetric(parent, label, value, unit, explanation, extraCls) {
  const metric = parent.createDiv({
    cls: extraCls ? "wh-metric " + extraCls : "wh-metric",
    attr: { title: explanation },
  });
  metric.createDiv({ cls: "wh-metric-label", text: label });
  const number = metric.createDiv({ cls: "wh-metric-value" });
  number.createSpan({ text: formatNumber.format(value) });
  number.createSpan({ cls: "wh-unit", text: unit });
  return metric;
}

class Heatmap extends MarkdownRenderChild {
  constructor(container, plugin, sourcePath, start) {
    super(container);
    this.plugin = plugin;
    this.sourcePath = sourcePath;
    this.start = start;
    this.offset = 0;
    this.selected = null;
  }

  onload() {
    this.plugin.views.add(this);
    void this.refresh();
  }

  onunload() {
    this.plugin.views.delete(this);
    this.revision = (this.revision || 0) + 1;
  }

  async refresh() {
    const revision = this.revision = (this.revision || 0) + 1;
    const today = dateKey();
    const weekday = (new Date(today).getUTCDay() + 6) % 7;
    const monday = shiftDay(today, -weekday - this.offset * 7);
    const from = shiftDay(monday, -7 * (WEEKS - 1));
    const to = shiftDay(monday, 6);
    const result = await this.plugin.readDays(this.start, today);
    if (revision !== this.revision) return;
    this.show({ today, from, to, notes: this.plugin.readNoteCounts(today), ...result });
  }

  show({ today, from, to, days, notes, unreadable }) {
    const root = this.containerEl;
    const oldScroll = root.querySelector?.(".wh-scroll")?.scrollLeft;
    const keepScroll = this.lastWindow === from;
    this.lastWindow = from;
    root.empty();
    root.addClass("writing-heatmap");
    const anchor = today < to ? today : to;
    if (this.selected && (this.selected < from || this.selected > anchor)) this.selected = null;

    const panel = root.createDiv({ cls: "wh-panel" });
    const header = panel.createDiv({ cls: "wh-header" });
    header.createEl("h2", { text: "个人知识库" });
    const headerMeta = header.createDiv({ cls: "wh-header-meta" });
    const periodText = this.offset ? from + " — " + anchor : "最近 " + WEEKS + " 周";
    headerMeta.createSpan({
      cls: "wh-month-label",
      text: today.slice(0, 4) + " 年 " + Number(today.slice(5, 7)) + " 月 · " + periodText,
      attr: { title: from + " — " + anchor },
    });
    if (from > this.start || this.offset > 0) {
      const controls = headerMeta.createDiv({ cls: "wh-controls" });
      const previous = controls.createEl("button", { text: "‹", attr: { type: "button", "aria-label": "前 " + WEEKS + " 周" } });
      previous.disabled = from <= this.start;
      previous.onclick = () => { this.offset += WEEKS; void this.refresh(); };
      const next = controls.createEl("button", { text: "›", attr: { type: "button", "aria-label": "后 " + WEEKS + " 周" } });
      next.disabled = this.offset === 0;
      next.onclick = () => { this.offset = Math.max(0, this.offset - WEEKS); void this.refresh(); };
    }

    const { todayWords, month, streak } = totals(days, today, this.start);
    const metrics = panel.createDiv({ cls: "wh-metrics" });
    const original = "统计 " + FOLDERS.join("、") + " 的累计新增字数";
    addMetric(metrics, "今日原创", todayWords, "字", original);
    addMetric(metrics, "本月原创", month, "字", original, "wh-metric-em");
    addMetric(metrics, "连续记录", streak, "天", "连续有原创新增字数的天数，今日尚未写作时从昨天算起");
    addMetric(metrics, "本月新增个人笔记", notes.personal, "篇",
      FOLDERS.join("、") + " · 未标明日期的 " + notes.personalUndated + " 篇暂不计入");
    addMetric(metrics, "本月外部摘抄", notes.external, "篇",
      LITERATURE + " · 未标明日期的 " + notes.externalUndated + " 篇暂不计入");

    const scroll = panel.createDiv({ cls: "wh-scroll" });
    const chart = scroll.createDiv({ cls: "wh-chart" });
    const months = chart.createDiv({ cls: "wh-months" });
    const grid = chart.createDiv({ cls: "wh-grid", attr: { "aria-label": "每日新增字数" } });
    const cells = new Map();
    for (const [row, label] of [[1, "一"], [3, "三"], [5, "五"], [7, "日"]]) {
      const tag = grid.createSpan({ cls: "wh-weekday", text: label });
      tag.style.gridRow = row;
      tag.style.gridColumn = 1;
    }
    let lastMonth;
    for (let index = 0; index < WEEKS * 7; index++) {
      const day = shiftDay(from, index);
      const column = Math.floor(index / 7) + 2;
      const month = Number(day.slice(5, 7));
      if (index % 7 === 0 && month !== lastMonth) {
        const tag = months.createSpan({ text: month + "月" });
        tag.style.gridColumn = column;
        lastMonth = month;
      }
      const value = days.get(day)?.added || 0;
      const missing = day < this.start;
      const status = missing ? "无数据" : "新增 " + value + " 字";
      const label = day + "，" + status;
      const cell = grid.createEl(day <= today ? "button" : "span", {
        cls: "wh-cell", attr: day <= today ? { type: "button", title: label, "aria-label": label } : { "aria-hidden": "true" },
      });
      cell.style.gridColumn = column;
      cell.style.gridRow = index % 7 + 1;
      if (day > today) continue;
      if (missing) cell.addClass("wh-missing");
      else cell.dataset.level = cssLevel(value);
      cell.onclick = () => {
        this.selected = this.selected === day ? null : day;
        showDetails();
      };
      cells.set(day, cell);
    }
    const toolbar = panel.createDiv({ cls: "wh-toolbar" });
    toolbar.createSpan({
      cls: "wh-note-source",
      text: "按笔记日期统计",
      attr: { title: "按创建日期或日期属性归月；日复盘也可使用日期文件名。" },
    });
    const legend = toolbar.createDiv({ cls: "wh-legend", attr: { title: "原创新增字数 · 0、1–99、100–299、300–699、700 及以上" } });
    legend.createSpan({ text: "少" });
    for (let level = 0; level <= 4; level++) {
      legend.createSpan({ cls: "wh-cell", attr: { "data-level": level } });
    }
    legend.createSpan({ text: "多" });
    legend.createSpan({ cls: "wh-cell wh-missing" });
    legend.createSpan({ text: "无数据" });
    const details = panel.createDiv({ cls: "wh-details", attr: { "aria-live": "polite" } });
    const showDetails = () => {
      for (const [day, cell] of cells) cell.setAttribute("aria-pressed", String(day === this.selected));
      details.hidden = !this.selected;
      if (this.selected) this.showDay(details, days.get(this.selected));
      else details.empty();
    };
    showDetails();
    scroll.scrollLeft = keepScroll && oldScroll !== undefined ? oldScroll : scroll.scrollWidth;
    if (unreadable || this.plugin.ledger?.error || this.plugin.startError) {
      panel.createDiv({
        cls: "wh-status wh-error",
        text: this.plugin.startError ? "本机记录器未能启动，已保存的记录仍可查看。"
          : this.plugin.ledger?.error ? "本机计数暂未同步到库，正在重试。"
            : "有 " + unreadable + " 份统计记录暂不可读，数字可能不完整。",
      });
    }
  }

  showDay(details, result) {
    details.empty();
    const summary = details.createDiv({ cls: "wh-summary" });
    summary.createEl("time", { text: this.selected, attr: { datetime: this.selected } });
    if (this.selected < this.start) {
      summary.createSpan({ cls: "wh-day-missing", text: "无记录" });
      return;
    }
    summary.createSpan({
      cls: "wh-added", text: "新增 " + (result?.added || 0) + " 字",
    });
    summary.createSpan({
      cls: "wh-removed", text: "删除 " + (result?.removed || 0) + " 字",
    });
    const entries = Object.entries(result?.notes || {}).sort((a, b) => b[1].added - a[1].added);
    if (!entries.length) return;
    const list = details.createEl("ul");
    for (const [path, stats] of entries) {
      const item = list.createEl("li");
      const file = this.plugin.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) {
        const link = item.createEl("a", {
          cls: "internal-link", text: file.basename, href: path,
          attr: { "data-href": path, title: path },
        });
        link.onclick = (event) => {
          event.preventDefault();
          void this.plugin.app.workspace.openLinkText(path, this.sourcePath, event.ctrlKey || event.metaKey);
        };
      } else {
        item.createSpan({ cls: "wh-note-path", text: path });
      }
      item.createSpan({
        cls: "wh-note-path",
        text: " · " + path.split("/")[0] + " · +" + stats.added + " / −" + stats.removed,
      });
    }
  }
}

class WritingHeatmapPlugin extends Plugin {
  onload() {
    this.views = new Set();
    this.inspirationViews = new Set();
    this.logCache = new Map();
    this.pluginData = {};
    this.inboxTracker = new InboxMoveTracker((data) => this.saveInboxTrackerData(data));
    try {
      this.ledger = new WritingLedger(this.app, () => this.refresh());
      if (!editorInfoField) throw new Error("当前 Obsidian 版本缺少所需的编辑器 API");
      this.registerEditorExtension(editorTracker(this));
    } catch (error) {
      this.startError = error;
      console.error("写作热力图：无法启动记录器", error);
    }
    this.registerMarkdownCodeBlockProcessor("writing-heatmap", (source, element, context) => {
      const start = source.match(/^\s*start:\s*(\S+)\s*$/m)?.[1];
      if (!validDay(start)) {
        element.createEl("p", { text: "请在写作热力图代码块里填写有效的启用日期。" });
        return;
      }
      context.addChild(new Heatmap(element, this, context.sourcePath, start));
    });
    this.registerMarkdownCodeBlockProcessor("creative-inspiration", (_source, element, context) => {
      context.addChild(new InspirationBoard(element, this, context.sourcePath));
    });
    void this.loadInboxTrackerData();
    for (const event of ["create", "modify", "delete", "rename"]) {
      this.registerEvent(this.app.vault.on(event, (file, oldPath) => {
        if (file.path.startsWith(DATA_FOLDER + "/") || oldPath?.startsWith(DATA_FOLDER + "/")) {
          this.logCache.delete(file.path);
          if (oldPath) this.logCache.delete(oldPath);
          this.refresh();
        } else if (event !== "modify" && [file.path, oldPath].some((path) => {
          const scope = path?.split("/")[0];
          return FOLDERS.includes(scope) || scope === LITERATURE;
        })) {
          this.refresh();
        }
        if (event === "create" && inboxCategory(file.path)) {
          this.refreshInspiration();
        } else if (event === "rename") {
          const trackedChanged = this.inboxTracker.handleRename(oldPath, file.path, new Date());
          if (
            trackedChanged ||
            inboxCategory(oldPath) || inboxCategory(file.path) ||
            isTrashNote(oldPath) || isTrashNote(file.path)
          ) {
            this.refreshInspiration();
          }
        } else if (event === "delete") {
          const trackedChanged = this.inboxTracker.handleDelete(file.path);
          if (trackedChanged || inboxCategory(file.path) || isTrashNote(file.path)) {
            this.refreshInspiration();
          }
        }
      }));
    }
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      const scope = noteFolder(file.path);
      if (FOLDERS.includes(scope) || scope === LITERATURE) this.refresh();
      if (inboxCategory(file.path)) this.refreshInspiration();
    }));
    this.registerInterval(window.setInterval(() => {
      if (this.latestDay !== dateKey()) this.refresh();
      if (this.latestLocalDay !== localDateKey()) this.refreshInspiration();
    }, 30_000));
  }

  onunload() {
    this.ledger?.close();
    clearTimeout(this.timer);
    clearTimeout(this.inspirationTimer);
    this.views.clear();
    this.inspirationViews.clear();
  }

  record(path, before, after, changes) {
    this.ledger?.add(dateKey(), path, countEdit(before.toString(), after.toString(), changes));
  }

  refresh() {
    this.latestDay = dateKey();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      for (const view of this.views) void view.refresh();
    }, 120);
  }

  refreshInspiration() {
    this.latestLocalDay = localDateKey();
    clearTimeout(this.inspirationTimer);
    this.inspirationTimer = setTimeout(() => {
      for (const view of this.inspirationViews) view.refresh();
    }, 80);
  }

  async loadInboxTrackerData() {
    try {
      const raw = typeof this.loadData === "function" ? await this.loadData() : null;
      this.pluginData = raw && typeof raw === "object" ? raw : {};
      this.inboxTracker.load(this.pluginData);
    } catch (error) {
      this.pluginData = {};
      this.inboxTracker.load(null);
      console.error("Inbox 看板：无法读取移动记录", error);
    }
    const refreshAfterLayout = () => this.refreshInspiration();
    if (typeof this.app.workspace?.onLayoutReady === "function") {
      this.app.workspace.onLayoutReady(refreshAfterLayout);
    }
    this.refreshInspiration();
  }

  async saveInboxTrackerData(trackerData) {
    if (typeof this.saveData !== "function") return;
    const next = Object.assign({}, this.pluginData || {}, { inboxTracker: trackerData });
    this.pluginData = next;
    await this.saveData(next);
  }

  async captureInspiration(rawContent) {
    const file = await createInspirationNote(this.app.vault, rawContent, new Date());
    this.refreshInspiration();
    return file;
  }

  readDashboardSummary(today = localDateKey()) {
    return computeDashboardStats(
      this.app.vault.getMarkdownFiles(),
      (file) => this.app.metadataCache.getFileCache(file)?.frontmatter,
      this.inboxTracker,
      today,
    );
  }

  readNoteCounts(today) {
    return countNotes(this.app.vault.getMarkdownFiles(),
      (file) => this.app.metadataCache.getFileCache(file)?.frontmatter, today);
  }

  async readDays(from, to) {
    const folder = this.app.vault.getAbstractFileByPath(DATA_FOLDER);
    const newest = new Map();
    let unreadable = 0;
    for (const file of folder?.children || []) {
      const matched = file.name.match(DATA_FILE);
      if (!(file instanceof TFile) || !matched) continue;
      const [, day, device] = matched;
      if (!validDay(day) || day < from || day > to) continue;
      try {
        if (!this.logCache.has(file.path)) {
          const content = await this.app.vault.cachedRead(file);
          this.logCache.set(file.path, decodeLog(content, day, device));
        }
        const log = this.logCache.get(file.path);
        const key = day + "/" + device;
        const old = newest.get(key);
        // A Syncthing conflict copy is another snapshot from the same writer.
        if (!old || log.sequence > old.sequence) newest.set(key, log);
      } catch (error) {
        unreadable++;
        console.error("写作热力图：无法读取 " + file.path, error);
      }
    }
    const days = new Map();
    for (const log of newest.values()) {
      const day = days.get(log.date) || { notes: {}, added: 0, removed: 0 };
      mergeCounts(day.notes, log.notes);
      for (const counts of Object.values(log.notes)) {
        day.added += counts.added;
        day.removed += counts.removed;
      }
      days.set(log.date, day);
    }
    return { days, unreadable };
  }
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function localDateTimeParts(when = new Date()) {
  return {
    year: String(when.getFullYear()),
    month: pad2(when.getMonth() + 1),
    day: pad2(when.getDate()),
    hour: pad2(when.getHours()),
    minute: pad2(when.getMinutes()),
    second: pad2(when.getSeconds()),
  };
}

function localDateKey(when = new Date()) {
  const p = localDateTimeParts(when);
  return `${p.year}-${p.month}-${p.day}`;
}

function dateTimeStamp(when = new Date()) {
  const p = localDateTimeParts(when);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

function localDateTimeFull(when = new Date()) {
  const p = localDateTimeParts(when);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function createNoteId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function weekStartDay(day) {
  const weekday = (new Date(day).getUTCDay() + 6) % 7;
  return shiftDay(day, -weekday);
}

function isSameWeek(day, today) {
  return validDay(day) && validDay(today) && weekStartDay(day) === weekStartDay(today);
}

function isMarkdownNote(path) {
  return typeof path === "string" && /\.md$/i.test(path) && !/\.sync-conflict-[^/]+\.md$/i.test(path);
}

function isInInbox(path) {
  return typeof path === "string" && (path === INBOX_FOLDER || path.startsWith(INBOX_FOLDER + "/"));
}

function isInspirationNote(path) {
  return isMarkdownNote(path) && path.startsWith(INSPIRATION_FOLDER + "/");
}

function isOrdinaryInboxNote(path) {
  return isMarkdownNote(path) && path.startsWith(INBOX_FOLDER + "/") && !path.startsWith(INSPIRATION_FOLDER + "/");
}

function inboxCategory(path) {
  if (isInspirationNote(path)) return "inspiration";
  if (isOrdinaryInboxNote(path)) return "inbox";
  return null;
}

function isTrashNote(path) {
  return isMarkdownNote(path) && path.startsWith(TRASH_FOLDER + "/");
}

function folderOf(path) {
  if (typeof path !== "string") return "";
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function categoryFolder(category) {
  return category === "inspiration" ? INSPIRATION_FOLDER : INBOX_FOLDER;
}

function parseNoteCreated(file, frontmatter) {
  for (const field of NOTE_DATES) {
    const value = frontmatter?.[field];
    if (value instanceof Date && Number.isFinite(value.getTime())) {
      const p = localDateTimeParts(value);
      const day = `${p.year}-${p.month}-${p.day}`;
      const time = `${p.hour}:${p.minute}`;
      return { day, time, full: `${day} ${time}`, sortMs: value.getTime() };
    }
    if (typeof value !== "string") continue;
    const source = value.trim();
    const match = source.match(
      /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/i
    );
    if (!match || Number(match[1]) < 1900) continue;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const dayNum = Number(match[3]);
    const day = [match[1], pad2(month), pad2(dayNum)].join("-");
    if (!validDay(day)) continue;
    if (match[7]) {
      const instant = new Date(source);
      if (Number.isFinite(instant.getTime())) {
        const p = localDateTimeParts(instant);
        const zonedDay = `${p.year}-${p.month}-${p.day}`;
        const time = `${p.hour}:${p.minute}`;
        return { day: zonedDay, time, full: `${zonedDay} ${time}`, sortMs: instant.getTime() };
      }
    }
    if (match[4] !== undefined && match[5] !== undefined) {
      const hour = Number(match[4]);
      const minute = Number(match[5]);
      const second = match[6] !== undefined ? Number(match[6]) : 0;
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59) {
        const time = `${pad2(hour)}:${pad2(minute)}`;
        const sortMs = new Date(year, month - 1, dayNum, hour, minute, second).getTime();
        return { day, time, full: `${day} ${time}`, sortMs };
      }
    }
    return { day, time: null, full: day, sortMs: new Date(year, month - 1, dayNum, 0, 0, 0).getTime() };
  }
  const ctime = file?.stat?.ctime;
  if (Number.isFinite(ctime) && ctime > 0) {
    const p = localDateTimeParts(new Date(ctime));
    const day = `${p.year}-${p.month}-${p.day}`;
    const time = `${p.hour}:${p.minute}`;
    return { day, time, full: `${day} ${time}`, sortMs: ctime };
  }
  return { day: null, time: null, full: "", sortMs: 0 };
}

function formatInspirationTime(created, today) {
  if (!created?.day) return "";
  const datePart = created.day.slice(0, 4) === today.slice(0, 4) ? created.day.slice(5) : created.day;
  return created.time ? `${datePart} ${created.time}` : datePart;
}

function generateInspirationTitle(content, now = new Date()) {
  const firstLine = String(content || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0) || "";
  let cleaned = firstLine
    .replace(/^(?:[#>*+-]+\s+|\d+[.)]\s+|\[[ xX]\]\s+)+/, "")
    .replace(/[\\/:*?"<>|#^\[\]\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+/, "")
    .replace(/[.\s。，,：:；;、\-_~～]+$/u, "")
    .trim();
  const maxLen = 24;
  const chars = Array.from(cleaned);
  if (chars.length > maxLen) {
    let cut = maxLen;
    for (let i = 6; i < maxLen; i++) {
      if (/[。！？!?；;，,]/.test(chars[i])) {
        cut = i;
        break;
      }
    }
    cleaned = chars.slice(0, cut).join("");
  }
  cleaned = cleaned
    .replace(/^[.\s]+/, "")
    .replace(/[.\s。，,：:；;、\-_~～]+$/u, "")
    .trim();
  if (!cleaned || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
    const p = localDateTimeParts(now);
    return `灵感 ${p.year}-${p.month}-${p.day} ${p.hour}-${p.minute}`;
  }
  return cleaned;
}

function buildInspirationContent(rawContent, now = new Date()) {
  return `---\ncreated: ${dateTimeStamp(now)}\n---\n${rawContent}`;
}

async function ensureFolder(vault, folderPath) {
  const parts = folderPath.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (!vault.getAbstractFileByPath(current)) {
      try {
        await vault.createFolder(current);
      } catch (error) {
        if (!vault.getAbstractFileByPath(current)) throw error;
      }
    }
  }
}

function findUniqueInspirationPath(vault, folderPath, baseTitle, startSuffix = 1) {
  const folder = vault.getAbstractFileByPath(folderPath);
  const existingNames = new Set(
    (folder?.children || [])
      .map((child) => typeof child?.name === "string" ? child.name.toLowerCase() : null)
      .filter(Boolean)
  );
  for (let suffix = startSuffix; suffix < startSuffix + 10_000; suffix++) {
    const fileName = suffix === 1 ? `${baseTitle}.md` : `${baseTitle} ${suffix}.md`;
    const candidate = `${folderPath}/${fileName}`;
    if (!existingNames.has(fileName.toLowerCase()) && !vault.getAbstractFileByPath(candidate)) {
      return { path: candidate, suffix };
    }
  }
  throw new Error("无法生成不重名的灵感笔记文件名");
}

async function createInspirationNote(vault, rawContent, now = new Date()) {
  if (typeof rawContent !== "string" || !rawContent.trim()) {
    throw new Error("请输入灵感内容");
  }
  await ensureFolder(vault, INSPIRATION_FOLDER);
  const baseTitle = generateInspirationTitle(rawContent, now);
  const noteContent = buildInspirationContent(rawContent, now);
  let nextSuffix = 1;
  for (let attempt = 0; attempt < 20; attempt++) {
    const { path, suffix } = findUniqueInspirationPath(vault, INSPIRATION_FOLDER, baseTitle, nextSuffix);
    try {
      return await vault.create(path, noteContent);
    } catch (error) {
      if (vault.getAbstractFileByPath(path)) {
        nextSuffix = suffix + 1;
        continue;
      }
      throw error;
    }
  }
  throw new Error("创建灵感笔记失败：文件名冲突次数过多");
}

class InboxMoveTracker {
  constructor(saveFn = async () => {}) {
    this.saveFn = saveFn;
    this.notes = new Map();
    this.pathIndex = new Map();
    this.events = [];
    this.loaded = false;
    this.pendingEvents = [];
    this.saveChain = Promise.resolve();
  }

  load(rawData) {
    const nextNotes = new Map();
    const nextIndex = new Map();
    const stored = rawData?.inboxTracker;
    if (stored && typeof stored === "object" && stored.version === INBOX_TRACKER_VERSION) {
      const rawNotes = stored.notes;
      if (rawNotes && typeof rawNotes === "object" && !Array.isArray(rawNotes)) {
        for (const [id, entry] of Object.entries(rawNotes)) {
          if (!id || !entry || typeof entry !== "object") continue;
          if (!["inbox", "inspiration"].includes(entry.sourceCategory)) continue;
          if (!["processed", "restored", "in_inbox"].includes(entry.status)) continue;
          if (entry.status === "processed" && !validDay(entry.processedWeek)) continue;
          const currentPath = typeof entry.currentPath === "string" && isMarkdownNote(entry.currentPath)
            ? entry.currentPath
            : null;
          const clean = {
            id,
            currentPath,
            sourceCategory: entry.sourceCategory,
            sourceFolder: typeof entry.sourceFolder === "string" ? entry.sourceFolder : categoryFolder(entry.sourceCategory),
            targetFolder: typeof entry.targetFolder === "string" ? entry.targetFolder : "",
            movedAt: typeof entry.movedAt === "string" ? entry.movedAt : "",
            processedWeek: entry.status === "processed" ? entry.processedWeek : null,
            status: entry.status,
          };
          nextNotes.set(id, clean);
          if (currentPath) nextIndex.set(currentPath, id);
        }
      }
      this.events = Array.isArray(stored.events)
        ? stored.events.filter((e) => e && typeof e === "object").slice(-MAX_MOVE_EVENTS)
        : [];
    } else {
      this.events = [];
    }
    this.notes = nextNotes;
    this.pathIndex = nextIndex;
    this.loaded = true;
    const queued = this.pendingEvents.splice(0);
    let dirty = false;
    for (const item of queued) {
      if (item.type === "rename") {
        if (this.applyRename(item.oldPath, item.newPath, item.when)) dirty = true;
      } else if (item.type === "delete") {
        if (this.applyDelete(item.path)) dirty = true;
      }
    }
    if (dirty) void this.persist();
  }

  recordEvent(event) {
    this.events.push(event);
    if (this.events.length > MAX_MOVE_EVENTS) {
      this.events.splice(0, this.events.length - MAX_MOVE_EVENTS);
    }
  }

  applyRename(oldPath, newPath, when = new Date()) {
    if (typeof oldPath !== "string" || typeof newPath !== "string" || oldPath === newPath) return false;
    if (!isMarkdownNote(oldPath) && !isMarkdownNote(newPath)) return false;
    const today = typeof when === "string" ? when : localDateKey(when);
    const movedAt = typeof when === "string" ? `${when} 00:00:00` : localDateTimeFull(when);
    if (!validDay(today)) return false;
    const week = weekStartDay(today);

    const fromCat = inboxCategory(oldPath);
    const toCat = inboxCategory(newPath);
    const toTrash = isTrashNote(newPath);
    const existingId = this.pathIndex.get(oldPath);
    const existing = existingId ? this.notes.get(existingId) : null;

    // 1. Inbox -> Trash: mark processed under the source Inbox category.
    if (fromCat && toTrash) {
      const noteId = existing ? existing.id : createNoteId();
      if (existing) this.pathIndex.delete(oldPath);
      const sourceFolder = categoryFolder(fromCat);
      const targetFolder = folderOf(newPath);
      this.notes.set(noteId, {
        id: noteId,
        currentPath: newPath,
        sourceCategory: fromCat,
        sourceFolder,
        targetFolder,
        movedAt,
        processedWeek: week,
        status: "processed",
      });
      this.pathIndex.set(newPath, noteId);
      this.recordEvent({
        noteId,
        sourceCategory: fromCat,
        sourceFolder,
        targetFolder,
        fromPath: oldPath,
        toPath: newPath,
        movedAt,
        week,
        action: "processed",
      });
      return true;
    }

    // 2. Existing tracked note moved back into Inbox (e.g. restored from Trash, or moved between Inbox categories).
    if (existing && toCat) {
      this.pathIndex.delete(oldPath);
      const targetFolder = folderOf(newPath);
      const wasProcessed = existing.status === "processed";
      existing.currentPath = newPath;
      existing.targetFolder = targetFolder;
      existing.movedAt = movedAt;
      if (wasProcessed) {
        existing.status = "restored";
        existing.processedWeek = null;
        this.recordEvent({
          noteId: existing.id,
          sourceCategory: existing.sourceCategory,
          sourceFolder: folderOf(oldPath),
          targetFolder,
          fromPath: oldPath,
          toPath: newPath,
          movedAt,
          week,
          action: "restored",
        });
      } else if (fromCat && fromCat !== toCat) {
        existing.sourceCategory = toCat;
        existing.sourceFolder = categoryFolder(toCat);
        existing.status = "in_inbox";
        this.recordEvent({
          noteId: existing.id,
          sourceCategory: toCat,
          sourceFolder: categoryFolder(fromCat),
          targetFolder,
          fromPath: oldPath,
          toPath: newPath,
          movedAt,
          week,
          action: "category_changed",
        });
      }
      this.pathIndex.set(newPath, existing.id);
      return true;
    }

    // 3. Untracked note moved between the two Inbox categories: update category record, not processed.
    if (!existing && fromCat && toCat && fromCat !== toCat) {
      const noteId = createNoteId();
      const sourceFolder = categoryFolder(fromCat);
      const targetFolder = folderOf(newPath);
      this.notes.set(noteId, {
        id: noteId,
        currentPath: newPath,
        sourceCategory: toCat,
        sourceFolder,
        targetFolder,
        movedAt,
        processedWeek: null,
        status: "in_inbox",
      });
      this.pathIndex.set(newPath, noteId);
      this.recordEvent({
        noteId,
        sourceCategory: toCat,
        sourceFolder,
        targetFolder,
        fromPath: oldPath,
        toPath: newPath,
        movedAt,
        week,
        action: "category_changed",
      });
      return true;
    }

    // 4. Existing tracked note renamed or moved outside Inbox (including renames inside Trash).
    if (existing) {
      this.pathIndex.delete(oldPath);
      if (isMarkdownNote(newPath)) {
        existing.currentPath = newPath;
        existing.targetFolder = folderOf(newPath);
        this.pathIndex.set(newPath, existing.id);
      } else {
        existing.currentPath = null;
      }
      return true;
    }

    return false;
  }

  applyDelete(path) {
    const existingId = this.pathIndex.get(path);
    if (!existingId) return false;
    const existing = this.notes.get(existingId);
    this.pathIndex.delete(path);
    if (!existing) return false;
    if (existing.status === "processed") {
      // Already moved into Trash earlier; emptying Trash keeps the completed count intact
      // while freeing currentPath so future notes with the same filename won't collide.
      existing.currentPath = null;
    } else {
      this.notes.delete(existingId);
    }
    return true;
  }

  handleRename(oldPath, newPath, when = new Date()) {
    if (!this.loaded) {
      this.pendingEvents.push({ type: "rename", oldPath, newPath, when });
      return false;
    }
    if (!this.applyRename(oldPath, newPath, when)) return false;
    void this.persist();
    return true;
  }

  handleDelete(path) {
    if (!this.loaded) {
      this.pendingEvents.push({ type: "delete", path });
      return false;
    }
    if (!this.applyDelete(path)) return false;
    void this.persist();
    return true;
  }

  countProcessedThisWeek(category, today) {
    if (!validDay(today)) return 0;
    const currentWeek = weekStartDay(today);
    let count = 0;
    for (const entry of this.notes.values()) {
      if (
        entry.status === "processed" &&
        entry.sourceCategory === category &&
        entry.processedWeek === currentWeek
      ) {
        count++;
      }
    }
    return count;
  }

  serialize() {
    return {
      version: INBOX_TRACKER_VERSION,
      notes: Object.fromEntries(this.notes),
      events: this.events.slice(-MAX_MOVE_EVENTS),
    };
  }

  persist() {
    const snapshot = this.serialize();
    this.saveChain = this.saveChain
      .then(() => this.saveFn(snapshot))
      .catch((error) => console.error("Inbox 看板：无法保存移动记录", error));
    return this.saveChain;
  }
}

function computeDashboardStats(files, frontmatterFor, tracker, today) {
  const inspirationItems = [];
  let inspirationWeekPending = 0;
  let inboxTotalPending = 0;
  let inboxWeekPending = 0;

  for (const file of files) {
    const cat = inboxCategory(file.path);
    if (!cat) continue;
    const created = parseNoteCreated(file, frontmatterFor(file));
    const isThisWeek = Boolean(created.day && isSameWeek(created.day, today));
    if (cat === "inspiration") {
      if (isThisWeek) inspirationWeekPending++;
      const title = file.basename ?? file.name.replace(/\.md$/i, "");
      inspirationItems.push({ file, title, created });
    } else {
      inboxTotalPending++;
      if (isThisWeek) inboxWeekPending++;
    }
  }

  inspirationItems.sort((a, b) =>
    (b.created.sortMs - a.created.sortMs) ||
    ((b.file.stat?.ctime || 0) - (a.file.stat?.ctime || 0)) ||
    b.file.path.localeCompare(a.file.path)
  );

  return {
    inspiration: {
      totalPending: inspirationItems.length,
      weekPending: inspirationWeekPending,
      weekProcessed: tracker ? tracker.countProcessedThisWeek("inspiration", today) : 0,
      items: inspirationItems,
      recent: inspirationItems.slice(0, INSPIRATION_PREVIEW_LIMIT),
    },
    inbox: {
      totalPending: inboxTotalPending,
      weekPending: inboxWeekPending,
      weekProcessed: tracker ? tracker.countProcessedThisWeek("inbox", today) : 0,
    },
  };
}

function stopLivePreviewPropagation(element) {
  if (typeof element?.addEventListener !== "function") return;
  for (const eventName of ["mousedown", "click", "keydown", "keyup", "keypress", "paste", "cut", "copy"]) {
    element.addEventListener(eventName, (event) => {
      event.stopPropagation();
    });
  }
}

class AllInspirationsModal extends (Modal || class {}) {
  constructor(app, plugin, sourcePath) {
    super(app);
    this.plugin = plugin;
    this.sourcePath = sourcePath;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ib-modal");
    const today = localDateKey();
    const { items } = this.plugin.readDashboardSummary(today).inspiration;
    const header = contentEl.createDiv({ cls: "ib-modal-header" });
    header.createEl("h3", { text: "全部待创作灵感" });
    header.createSpan({ cls: "ib-modal-count", text: `${formatNumber.format(items.length)} 篇` });
    if (!items.length) {
      contentEl.createDiv({ cls: "ib-empty", text: "暂无待创作灵感" });
      return;
    }
    const list = contentEl.createEl("ul", { cls: "ib-list ib-modal-list" });
    for (const item of items) {
      const row = list.createEl("li");
      const link = row.createEl("a", {
        cls: "ib-item internal-link",
        href: item.file.path,
        attr: { "data-href": item.file.path, title: item.file.path },
      });
      link.createSpan({ cls: "ib-item-title", text: item.title });
      const displayTime = formatInspirationTime(item.created, today);
      if (displayTime) {
        link.createSpan({
          cls: "ib-item-time",
          text: displayTime,
          attr: { title: item.created.full || displayTime },
        });
      }
      link.onclick = (event) => {
        event.preventDefault();
        void this.plugin.app.workspace.openLinkText(
          item.file.path, this.sourcePath, event.ctrlKey || event.metaKey
        );
        if (typeof this.close === "function") this.close();
      };
    }
  }

  onClose() {
    this.contentEl?.empty?.();
  }
}

class InspirationBoard extends MarkdownRenderChild {
  constructor(container, plugin, sourcePath) {
    super(container);
    this.plugin = plugin;
    this.sourcePath = sourcePath;
    this.saving = false;
  }

  onload() {
    this.plugin.inspirationViews.add(this);
    this.mount();
    this.refresh();
  }

  onunload() {
    this.plugin.inspirationViews.delete(this);
    clearTimeout(this.feedbackTimer);
  }

  mount() {
    const root = this.containerEl;
    root.empty();
    root.addClass("inspiration-board");

    // 1. 捕捉创作灵感独立编辑卡
    const captureCard = root.createDiv({ cls: "ib-panel ib-capture-card" });
    if (typeof captureCard.addEventListener === "function") {
      captureCard.addEventListener("mousedown", (event) => event.stopPropagation());
      captureCard.addEventListener("click", (event) => event.stopPropagation());
    }

    const capHead = captureCard.createDiv({ cls: "ib-header ib-cap-head" });
    capHead.createEl("h2", { text: "捕捉创作灵感" });

    const textarea = captureCard.createEl("textarea", {
      cls: "ib-textarea",
      attr: {
        rows: "2",
        placeholder: INSPIRATION_PLACEHOLDER,
        "aria-label": "捕捉创作灵感",
      },
    });
    textarea.value = "";
    stopLivePreviewPropagation(textarea);
    this.textarea = textarea;

    const actions = captureCard.createDiv({ cls: "ib-actions" });
    this.feedbackEl = actions.createSpan({
      cls: "ib-feedback",
      attr: { "aria-live": "polite" },
    });
    const right = actions.createDiv({ cls: "ib-action-right" });
    right.createSpan({ cls: "ib-shortcut", text: "Ctrl + Enter" });
    const saveBtn = right.createEl("button", {
      cls: "ib-save-btn",
      text: "保存灵感",
      attr: { type: "button" },
    });
    stopLivePreviewPropagation(saveBtn);
    this.saveBtn = saveBtn;

    const handleKeydown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        void this.submit();
      }
    };
    const handleInput = () => {
      this.autoResize();
      if (this.feedbackError) this.setFeedback("", false);
      this.updateButtonState();
    };
    if (typeof textarea.addEventListener === "function") {
      textarea.addEventListener("keydown", handleKeydown);
      textarea.addEventListener("input", handleInput);
    } else {
      textarea.onkeydown = handleKeydown;
      textarea.oninput = handleInput;
    }
    saveBtn.onclick = (event) => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      void this.submit();
    };

    // 2. 下半区双栏：左 创作灵感看板 + 待创作灵感列表，右 Inbox 处理看板
    const lowerGrid = root.createDiv({ cls: "ib-lower-grid" });

    const inspirationCard = lowerGrid.createDiv({ cls: "ib-panel ib-inspiration-card" });
    if (typeof inspirationCard.addEventListener === "function") {
      inspirationCard.addEventListener("mousedown", (event) => event.stopPropagation());
      inspirationCard.addEventListener("click", (event) => event.stopPropagation());
    }
    const inspHead = inspirationCard.createDiv({ cls: "ib-header ib-board-head" });
    inspHead.createEl("h2", { text: "创作灵感看板" });
    const allBtn = inspHead.createEl("button", {
      cls: "ib-all-btn",
      text: "查看全部 ›",
      attr: { type: "button" },
    });
    stopLivePreviewPropagation(allBtn);
    allBtn.onclick = (event) => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      this.openAllModal();
    };
    this.allBtn = allBtn;

    this.inspirationStatsEl = inspirationCard.createDiv({
      cls: "ib-stats ib-tri-row",
      attr: { "aria-label": "创作灵感看板" },
    });
    this.listSectionEl = inspirationCard.createDiv({ cls: "ib-list-section" });

    const inboxCard = lowerGrid.createDiv({ cls: "ib-panel ib-inbox-card" });
    if (typeof inboxCard.addEventListener === "function") {
      inboxCard.addEventListener("mousedown", (event) => event.stopPropagation());
      inboxCard.addEventListener("click", (event) => event.stopPropagation());
    }
    const inboxHead = inboxCard.createDiv({ cls: "ib-header ib-board-head" });
    inboxHead.createEl("h2", { text: "Inbox 处理看板" });
    inboxHead.createSpan({ cls: "ib-board-meta", text: INBOX_FOLDER });
    this.inboxStatsEl = inboxCard.createDiv({
      cls: "ib-inbox-rows",
      attr: { "aria-label": "Inbox 处理看板" },
    });

    this.updateButtonState();
  }

  autoResize() {
    if (!this.textarea?.style) return;
    if (typeof this.textarea.scrollHeight !== "number") return;
    this.textarea.style.height = "auto";
    const next = Math.min(Math.max(this.textarea.scrollHeight, 56), 240);
    this.textarea.style.height = next + "px";
  }

  updateButtonState() {
    if (!this.saveBtn) return;
    const empty = !String(this.textarea?.value || "").trim();
    this.saveBtn.disabled = this.saving || empty;
    this.saveBtn.textContent = this.saving ? "保存中…" : "保存灵感";
  }

  setFeedback(text, isError) {
    clearTimeout(this.feedbackTimer);
    this.feedbackError = Boolean(isError);
    if (!this.feedbackEl) return;
    this.feedbackEl.textContent = text;
    if (this.feedbackEl.classList) {
      this.feedbackEl.classList.toggle("is-error", Boolean(isError));
      this.feedbackEl.classList.toggle("is-visible", Boolean(text));
    }
    if (text && !isError) {
      this.feedbackTimer = setTimeout(() => {
        if (!this.feedbackError && this.feedbackEl) {
          this.feedbackEl.textContent = "";
          this.feedbackEl.classList?.remove("is-visible");
        }
      }, 1800);
    }
  }

  async submit() {
    if (this.saving) return;
    const raw = String(this.textarea?.value || "");
    if (!raw.trim()) return;
    this.saving = true;
    this.setFeedback("", false);
    this.updateButtonState();
    try {
      await this.plugin.captureInspiration(raw);
      if (this.textarea) {
        this.textarea.value = "";
        if (this.textarea.style) this.textarea.style.height = "";
      }
      this.setFeedback("已保存", false);
      this.refresh();
    } catch (error) {
      console.error("捕捉创作灵感：保存失败", error);
      this.setFeedback("保存失败，内容已保留", true);
    } finally {
      this.saving = false;
      this.updateButtonState();
    }
  }

  openAllModal() {
    if (typeof Modal === "function") {
      new AllInspirationsModal(this.plugin.app, this.plugin, this.sourcePath).open();
    }
  }

  refresh() {
    if (!this.inspirationStatsEl || !this.listSectionEl || !this.inboxStatsEl) return;
    const today = localDateKey();
    const summary = this.plugin.readDashboardSummary(today);
    this.renderInspirationStats(summary.inspiration);
    this.renderList(summary.inspiration, today);
    this.renderInboxStats(summary.inbox);
  }

  renderInspirationStats(stats) {
    this.inspirationStatsEl.empty();
    addMetric(this.inspirationStatsEl, "累计未处理", stats.totalPending, "篇", `当前 ${INSPIRATION_FOLDER} 中的全部未处理创作灵感`);
    addMetric(this.inspirationStatsEl, "本周未处理", stats.weekPending, "篇", `本周（周一至周日）创建且仍在 ${INSPIRATION_FOLDER} 中的创作灵感`);
    addMetric(this.inspirationStatsEl, "本周已处理", stats.weekProcessed, "篇", `本周从 ${INSPIRATION_FOLDER} 移入 ${TRASH_FOLDER} 的创作灵感`, "ib-metric-done");
    if (this.allBtn) {
      this.allBtn.setAttribute("title", `查看全部 ${stats.totalPending} 篇待创作灵感`);
    }
  }

  renderInboxStats(stats) {
    this.inboxStatsEl.empty();
    addMetric(this.inboxStatsEl, "累计未处理", stats.totalPending, "篇", `当前普通 ${INBOX_FOLDER}（不含创作灵感）中的全部笔记`, "ib-iv-row");
    addMetric(this.inboxStatsEl, "本周未处理", stats.weekPending, "篇", `本周（周一至周日）创建且仍在普通 ${INBOX_FOLDER} 中的笔记`, "ib-iv-row");
    addMetric(this.inboxStatsEl, "本周已处理", stats.weekProcessed, "篇", `本周从普通 ${INBOX_FOLDER} 移入 ${TRASH_FOLDER} 的笔记`, "ib-iv-row is-done");
  }

  renderList(stats, today) {
    this.listSectionEl.empty();
    const listTitle = this.listSectionEl.createDiv({ cls: "ib-list-label", text: "待创作灵感" });
    listTitle.setAttribute("aria-label", "待创作灵感");

    if (!stats.recent.length) {
      this.listSectionEl.createDiv({ cls: "ib-empty", text: "暂无待创作灵感" });
      return;
    }

    const list = this.listSectionEl.createEl("ul", { cls: "ib-list" });
    for (const item of stats.recent) {
      const row = list.createEl("li");
      const link = row.createEl("a", {
        cls: "ib-item internal-link",
        href: item.file.path,
        attr: { "data-href": item.file.path, title: item.file.path },
      });
      link.createSpan({ cls: "ib-item-title", text: item.title });
      const displayTime = formatInspirationTime(item.created, today);
      if (displayTime) {
        link.createSpan({
          cls: "ib-item-time",
          text: displayTime,
          attr: { title: item.created.full || displayTime },
        });
      }
      stopLivePreviewPropagation(link);
      link.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        void this.plugin.app.workspace.openLinkText(
          item.file.path, this.sourcePath, event.ctrlKey || event.metaKey
        );
      };
    }
  }
}

module.exports = WritingHeatmapPlugin;

module.exports.test = {
  applyBatch, countEdit, countNotes, dateKey, decodeLog, editorTracker, noteDate, tokens, totals,
  tracked, validDay, Heatmap, WritingLedger,
  INBOX_FOLDER, INSPIRATION_FOLDER, TRASH_FOLDER, INSPIRATION_PLACEHOLDER,
  localDateKey, dateTimeStamp, localDateTimeFull, weekStartDay, isSameWeek,
  isInInbox, isInspirationNote, isOrdinaryInboxNote, inboxCategory, isTrashNote,
  parseNoteCreated, formatInspirationTime, generateInspirationTitle, buildInspirationContent,
  createInspirationNote, computeDashboardStats, InboxMoveTracker, InspirationBoard, AllInspirationsModal,
};
