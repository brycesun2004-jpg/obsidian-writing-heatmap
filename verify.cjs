"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const load = Module._load;
class TFile {
  constructor(path, stat = {}) {
    this.path = path;
    this.name = path.split("/").at(-1);
    this.basename = this.name.replace(/\.md$/i, "");
    this.stat = stat;
  }
}
class Modal {
  constructor(app) {
    this.app = app;
    this.contentEl = new Element("div");
    this.opened = false;
    this.closed = false;
  }
  open() { this.opened = true; this.onOpen?.(); }
  close() { this.closed = true; this.onClose?.(); }
}
Module._load = function (name, ...args) {
  if (name === "obsidian") return {
    Plugin: class {},
    MarkdownRenderChild: class { constructor(container) { this.containerEl = container; } },
    Modal,
    TFile,
    editorInfoField: {},
  };
  if (name === "@codemirror/view") return { ViewPlugin: { fromClass: (type) => type } };
  return load.call(this, name, ...args);
};
const Plugin = require("./main");
Module._load = load;
const {
  applyBatch, countEdit, countNotes, dateKey, decodeLog, editorTracker, noteDate, tokens, totals,
  tracked, validDay, Heatmap, WritingLedger,
  INBOX_FOLDER, INSPIRATION_FOLDER, TRASH_FOLDER, INSPIRATION_PLACEHOLDER,
  localDateKey, dateTimeStamp, localDateTimeFull, weekStartDay, isSameWeek,
  isInInbox, isInspirationNote, isOrdinaryInboxNote, inboxCategory, isTrashNote,
  parseNoteCreated, formatInspirationTime, generateInspirationTitle, buildInspirationContent,
  createInspirationNote, computeDashboardStats, InboxMoveTracker, InspirationBoard, AllInspirationsModal,
} = Plugin.test;

function edit(text, from, to, insert) {
  return {
    iterChangedRanges: (visit) => visit(from, to, from, from + insert.length),
    iterGaps: (visit) => {
      if (from) visit(0, 0, from);
      if (to < text.length) visit(to, from + insert.length, text.length - to);
    },
  };
}
function counts(text, from, to, insert, added, removed) {
  const next = text.slice(0, from) + insert + text.slice(to);
  assert.deepEqual(countEdit(text, next, edit(text, from, to, insert)), { added, removed });
}
counts("", 0, 0, "你好 world", 3, 0);
counts("你好", 1, 2, "们", 1, 1);
counts("你好", 1, 1, "同学", 2, 0);
counts("你好", 0, 1, "", 0, 1);
counts("h", 1, 1, "ello", 0, 0);
counts("中 hello 文", 7, 7, "o", 0, 0);
counts("hello 中文", 0, 5, "world", 1, 1);
counts("hi world", 3, 3, "big ", 1, 0);
counts("hi world", 3, 8, "", 0, 1);
counts("hello", 4, 5, "", 0, 0);
const metadata = "---\ncreated: 2026-11-29\n标签: \n---\n正文";
counts(metadata, metadata.indexOf("\n---", 4), metadata.indexOf("\n---", 4), "学习", 0, 0);
assert.equal(tokens("前言 *你好*\n![[示意图.png]]\n[正文](https://example.com)\n- [x] [word](dest)").length, 7);
assert.equal(tokens("![图片](folder/image.png) 正文").length, 2);
assert.equal(tokens("\x60\x60\x60js\ncode here\n\x60\x60\x60\n下面").length, 2);
assert.equal(tokens("[[目标|标题]]\n<!--不显示-->\n数字 2026").length, 5);
assert.equal(tracked("2-Insights/表达/作品.md"), true);
assert.equal(tracked("4-output/作品.md"), true);
assert.equal(tracked("5-Review/复盘.md"), true);
assert.equal(tracked("5-Review-归档/复盘.md"), false);
assert.equal(tracked("5-Review/复盘.sync-conflict-20261129-102030-device.md"), false);
assert.equal(tracked("0-Inbox/作品.md"), false);
assert.equal(dateKey(new Date("2026-11-29T15:59:59Z")), "2026-11-29");
assert.equal(dateKey(new Date("2026-11-29T16:00:00Z")), "2026-11-30");
assert.equal(validDay("2026-02-30"), false);

const note = "2-Insights/作品.md";
const date = "2026-11-29", deviceA = "a".repeat(32), deviceB = "b".repeat(32);
const makeBatch = (sequence, added, removed) => ({ sequence, notes: { [note]: { added, removed } } });
const earlier = applyBatch("", date, deviceA, makeBatch(1, 2, 0));
const latest = applyBatch(earlier, date, deviceA, makeBatch(2, 1, 1));
assert.equal(applyBatch(latest, date, deviceA, makeBatch(2, 1, 1)), latest);
assert.deepEqual(decodeLog(latest, date, deviceA).notes[note], { added: 3, removed: 1 });
const otherDevice = applyBatch("", date, deviceB, makeBatch(1, 6, 2));

const updates = [];
const tracker = new (editorTracker({ record: (...args) => updates.push(args) }))();
const doc = { toString: () => "" }, newDoc = { toString: () => "你好" };
const makeUpdate = (path, event) => {
  const field = () => ({ file: { path } });
  return {
    view: { composing: false },
    transactions: [{
      docChanged: true, startState: { field, doc }, state: { field }, newDoc,
      isUserEvent: (expected) => event === expected, changes: edit("", 0, 0, "你好"),
    }],
  };
};
tracker.update(makeUpdate(note, "sync"));
tracker.update(makeUpdate("0-Inbox/test.md", "input.type"));
tracker.update(makeUpdate(note, "input.type"));
assert.equal(updates.length, 1);
assert.equal(updates[0][0], note);

class Element {
  constructor(tag, props = {}) {
    this.tag = tag;
    this.text = props.text || "";
    this.textContent = this.text;
    this.classes = (props.cls || "").split(" ").filter(Boolean);
    this.attrs = props.attr || {};
    this.style = {};
    this.dataset = {};
    this.children = [];
    this.listeners = {};
    this.classList = {
      add: (...names) => { for (const n of names) if (!this.classes.includes(n)) this.classes.push(n); },
      remove: (...names) => { this.classes = this.classes.filter((c) => !names.includes(c)); },
      toggle: (name, force) => {
        const has = this.classes.includes(name);
        const next = force === undefined ? !has : Boolean(force);
        if (next && !has) this.classes.push(name);
        if (!next && has) this.classes = this.classes.filter((c) => c !== name);
      },
      contains: (name) => this.classes.includes(name),
    };
  }
  addClass(name) { this.classList.add(name); }
  empty() { this.children.length = 0; }
  setAttribute(name, value) { this.attrs[name] = value; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  dispatch(name, event = {}) {
    for (const fn of this.listeners[name] || []) fn(event);
  }
  createEl(tag, props) {
    const child = new Element(tag, props);
    this.children.push(child);
    return child;
  }
  createDiv(props) { return this.createEl("div", props); }
  createSpan(props) { return this.createEl("span", props); }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
}

async function verify() {
  assert.equal(noteDate("2026/12/2"), "2026-12-02");
  assert.equal(noteDate("2026-12-01T17:45:00Z"), "2026-12-02");
  assert.equal(noteDate("2026-02-30"), null);
  const monthFiles = new Map([
    ["2-Insights/当月.md", { created: "2026-12-01" }],
    ["4-output/上月.md", { created: "2026-11-30", "日期": "2026-12-01" }],
    ["4-output/缺日期.md", {}],
    ["5-Review/1.Daily review/2026-12-02.md", {}],
    ["5-Review/1.Daily review/2026-12-31.md", {}],
    ["1-Literature/子目录/摘抄.md", { "日期": "2026年12月2日" }],
    ["1-Literature/摘抄.sync-conflict-20261202-100000-ABCD.md", { "日期": "2026-12-02" }],
    ["1-Literature-Archive/摘抄.md", { "日期": "2026-12-02" }],
    ["0-Inbox/排除.md", { created: "2026-12-01" }],
  ]);
  const monthlyNotes = countNotes(
    [...monthFiles.keys()].map((path) => ({ path, stat: { ctime: Date.parse("2026-12-02") } })),
    (file) => monthFiles.get(file.path), "2026-12-02",
  );
  assert.deepEqual(monthlyNotes, { personal: 2, external: 1, personalUndated: 1, externalUndated: 0 });
  const writingDays = new Map([
    ["2026-11-29", { added: 90 }], ["2026-11-30", { added: 10 }],
    ["2026-12-01", { added: 20 }], ["2026-12-02", { added: 0 }],
    ["2026-12-03", { added: 30 }],
  ]);
  assert.deepEqual(totals(writingDays, "2026-12-02", "2026-11-30"), { todayWords: 0, month: 20, streak: 2 });
  assert.deepEqual(totals(writingDays, "2026-12-03", "2026-11-29"), { todayWords: 30, month: 50, streak: 1 });
  const root = "写作统计数据/";
  const files = new Map([
    [new TFile(root + date + "--" + deviceA + ".md"), earlier],
    [new TFile(root + date + "--" + deviceA + ".sync-conflict-20261129-100000-DEV.md"), latest],
    [new TFile(root + date + "--" + deviceB + ".md"), otherDevice],
  ]);
  const plug = new Plugin();
  plug.logCache = new Map();
  plug.app = { vault: {
    getAbstractFileByPath: () => ({ children: [...files.keys()] }),
    cachedRead: (file) => files.get(file),
  } };
  const result = await plug.readDays(date, date);
  assert.equal(result.unreadable, 0);
  assert.deepEqual(result.days.get(date), {
    notes: { [note]: { added: 9, removed: 3 } }, added: 9, removed: 3,
  });
  const container = new Element("div");
  let realReads = 0;
  const map = new Heatmap(container, {
    app: { vault: { getAbstractFileByPath: (path) => path === note ? new TFile(path) : null } },
    readDays: async () => { realReads++; return result; },
    readNoteCounts: () => monthlyNotes,
  }, "主页.md", date);
  map.selected = date;
  map.show({ today: date, from: "2026-06-01", to: date, notes: monthlyNotes, ...result });
  const grid = container.descendants().find((node) => node.classes.includes("wh-grid"));
  assert.equal(grid.children.filter((node) => node.classes.includes("wh-cell")).length, 182);
  for (const label of ["今日原创", "本月原创", "连续记录", "本月新增个人笔记", "本月外部摘抄"]) {
    assert.ok(container.descendants().some((node) => node.text === label));
  }
  const todayCell = grid.children.find((node) => node.attrs["aria-label"] === date + "，新增 9 字");
  assert.equal(todayCell.dataset.level, 1);
  assert.equal(todayCell.attrs["aria-pressed"], "true");
  assert.equal(container.descendants().find((node) => node.tag === "a").attrs["data-href"], note);
  grid.children.find((node) => node.attrs["aria-label"] === "2026-11-28，无数据").onclick();
  assert.ok(container.descendants().some((node) => node.text === "无记录"));
  todayCell.onclick();
  assert.ok(container.descendants().some((node) => node.text === "新增 9 字"));
  assert.ok(container.descendants().some((node) => node.text === "删除 3 字"));
  todayCell.onclick();
  assert.ok(!container.descendants().some((node) => node.text === "新增 9 字"));
  await map.refresh();
  assert.equal(realReads, 1);
  assert.ok(!container.descendants().some((node) => /示例|真实数据/.test(node.text)));

  let storage, failAfterWrite = true;
  const contents = new Map();
  const app = {
    loadLocalStorage: () => storage,
    saveLocalStorage: (_key, state) => { storage = structuredClone(state); },
    vault: {
      getAbstractFileByPath: (name) => name === root.slice(0, -1) ? {} : contents.has(name) ? new TFile(name) : null,
      create: async (path, content) => {
        contents.set(path, content);
        if (failAfterWrite) throw Error("write acknowledgement interrupted");
      },
      process: async (file, update) => {
        contents.set(file.path, update(contents.get(file.path)));
        if (failAfterWrite) throw Error("write acknowledgement interrupted");
      },
    },
  };
  const originalLog = console.error;
  console.error = () => {};
  const first = new WritingLedger(app, () => {});
  first.add(date, note, { added: 4, removed: 1 });
  await first.flush();
  assert.ok(first.error);
  first.close();
  failAfterWrite = false;
  const retry = new WritingLedger(app, () => {});
  await retry.flush();
  retry.close();
  console.error = originalLog;
  const log = decodeLog([...contents.values()][0], date, retry.state.device);
  assert.deepEqual(log.notes[note], { added: 4, removed: 1 });
  assert.deepEqual(storage.days, {});
  console.log("PASS: word counts, date-aware note counts, month and streak, device merge, retry, and 26-week heatmap");

  // --- Unified Inbox & Creative Inspiration Capture, Trash Move Tracker, Dual Boards, and Modal tests ---
  assert.equal(INBOX_FOLDER, "0-Inbox");
  assert.equal(INSPIRATION_FOLDER, "0-Inbox/创作灵感");
  assert.equal(TRASH_FOLDER, "7-Trash");
  assert.equal(weekStartDay("2026-12-07"), "2026-12-07"); // Monday
  assert.equal(weekStartDay("2026-12-08"), "2026-12-07"); // Tuesday
  assert.equal(weekStartDay("2026-12-13"), "2026-12-07"); // Sunday
  assert.equal(weekStartDay("2026-12-14"), "2026-12-14"); // Next Monday
  assert.equal(isSameWeek("2026-12-07", "2026-12-13"), true);
  assert.equal(isSameWeek("2026-12-06", "2026-12-07"), false);
  assert.equal(isSameWeek("2026-12-14", "2026-12-13"), false);

  assert.equal(isInInbox("0-Inbox/日常.md"), true);
  assert.equal(isInInbox("0-Inbox/创作灵感/某灵感.md"), true);
  assert.equal(isInInbox("0-Inbox-Archive/旧.md"), false);
  assert.equal(inboxCategory("0-Inbox/日常.md"), "inbox");
  assert.equal(inboxCategory("0-Inbox/子目录/日常.md"), "inbox");
  assert.equal(inboxCategory("0-Inbox/创作灵感/某灵感.md"), "inspiration");
  assert.equal(inboxCategory("0-Inbox/创作灵感/某灵感.sync-conflict-20261208-100000-DEV.md"), null);
  assert.equal(inboxCategory("2-Insights/某笔记.md"), null);
  assert.equal(isOrdinaryInboxNote("0-Inbox/日常.md"), true);
  assert.equal(isOrdinaryInboxNote("0-Inbox/创作灵感/某灵感.md"), false);
  assert.equal(isInspirationNote("0-Inbox/创作灵感/某灵感.md"), true);
  assert.equal(isInspirationNote("0-Inbox/日常.md"), false);
  assert.equal(isTrashNote("7-Trash/已处理.md"), true);
  assert.equal(isTrashNote("7-Trash/子目录/已处理.md"), true);
  assert.equal(isTrashNote("7-Trash-Backup/旧.md"), false);

  const sampleNow = new Date(2026, 11, 8, 11, 5, 12); // Local time 2026-12-08 11:05:12
  assert.equal(localDateKey(sampleNow), "2026-12-08");
  assert.equal(dateTimeStamp(sampleNow), "2026-12-08 11:05");
  assert.equal(localDateTimeFull(sampleNow), "2026-12-08 11:05:12");
  assert.equal(generateInspirationTitle("\n  # 今天突然意识到一件事：表达不是为了证明自己。\n第二行内容", sampleNow), "今天突然意识到一件事：表达不是为了证明自己");
  assert.equal(generateInspirationTitle("关于/表达:与*创作?的<思考>|", sampleNow), "关于 表达 与 创作 的 思考");
  assert.equal(generateInspirationTitle("??? / : *", sampleNow), "灵感 2026-12-08 11-05");
  assert.equal(generateInspirationTitle("CON", sampleNow), "灵感 2026-12-08 11-05");
  assert.equal(generateInspirationTitle("第一句很长而且超过六个字，后面还有更多补充细节文字继续延伸下去", sampleNow), "第一句很长而且超过六个字");

  const rawMultiline = "第一行想法\n\n第二行补充细节\n- 要点一";
  const builtContent = buildInspirationContent(rawMultiline, sampleNow);
  assert.equal(builtContent, "---\ncreated: 2026-12-08 11:05\n---\n" + rawMultiline);

  // Mock vault for note creation + collision avoidance
  const vaultFiles = new Map();
  const vaultFolders = new Set(["0-Inbox"]);
  const mockVault = {
    getAbstractFileByPath(path) {
      if (vaultFiles.has(path)) return vaultFiles.get(path);
      if (vaultFolders.has(path)) {
        const prefix = path + "/";
        const children = [...vaultFiles.values()].filter((f) => f.path.startsWith(prefix) && !f.path.slice(prefix.length).includes("/"));
        return { path, children };
      }
      return null;
    },
    async createFolder(path) { vaultFolders.add(path); },
    async create(path, content) {
      if (vaultFiles.has(path)) throw new Error("File already exists");
      const file = new TFile(path, { ctime: sampleNow.getTime() });
      file.content = content;
      vaultFiles.set(path, file);
      return file;
    },
    getMarkdownFiles() { return [...vaultFiles.values()]; },
  };
  const created1 = await createInspirationNote(mockVault, "同样的灵感开头\n版本一", sampleNow);
  const created2 = await createInspirationNote(mockVault, "同样的灵感开头\n版本二", sampleNow);
  const created3 = await createInspirationNote(mockVault, "同样的灵感开头\n版本三", sampleNow);
  assert.equal(created1.path, "0-Inbox/创作灵感/同样的灵感开头.md");
  assert.equal(created2.path, "0-Inbox/创作灵感/同样的灵感开头 2.md");
  assert.equal(created3.path, "0-Inbox/创作灵感/同样的灵感开头 3.md");
  assert.ok(created1.content.endsWith("同样的灵感开头\n版本一"));
  assert.ok(created2.content.endsWith("同样的灵感开头\n版本二"));

  // Unified Trash-based InboxMoveTracker lifecycle tests
  let savedPluginData = null;
  const tracker = new InboxMoveTracker(async (data) => {
    savedPluginData = { inboxTracker: structuredClone(data) };
  });
  tracker.load(null);

  // 1. Moving to other normal folders must NOT count as processed
  tracker.handleRename("0-Inbox/普通A.md", "2-Insights/普通A.md", new Date(2026, 11, 8, 10, 0, 0));
  tracker.handleRename("0-Inbox/创作灵感/灵感A.md", "4-output/灵感A.md", new Date(2026, 11, 8, 10, 5, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-08"), 0);
  assert.equal(tracker.countProcessedThisWeek("inspiration", "2026-12-08"), 0);

  // 2. Moving from non-Inbox folder into 7-Trash must NOT count
  tracker.handleRename("2-Insights/普通A.md", "7-Trash/普通A.md", new Date(2026, 11, 8, 10, 10, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-08"), 0);

  // 3. Direct permanent delete from Inbox must NOT count
  tracker.handleDelete("0-Inbox/直接删除.md");
  tracker.handleDelete("0-Inbox/创作灵感/直接删除灵感.md");
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-08"), 0);
  assert.equal(tracker.countProcessedThisWeek("inspiration", "2026-12-08"), 0);

  // 4. Moving between the two Inbox categories updates category, does NOT count as processed
  tracker.handleRename("0-Inbox/跨类.md", "0-Inbox/创作灵感/跨类.md", new Date(2026, 11, 8, 10, 15, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-08"), 0);
  assert.equal(tracker.countProcessedThisWeek("inspiration", "2026-12-08"), 0);
  // Moving it from updated category to 7-Trash counts ONLY under inspiration
  tracker.handleRename("0-Inbox/创作灵感/跨类.md", "7-Trash/跨类.md", new Date(2026, 11, 8, 21, 0, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-08"), 0);
  assert.equal(tracker.countProcessedThisWeek("inspiration", "2026-12-08"), 1);

  // 5. Ordinary Inbox -> 7-Trash counts ONLY under inbox (separate from inspiration)
  tracker.handleRename("0-Inbox/日常1.md", "7-Trash/日常1.md", new Date(2026, 11, 8, 21, 10, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-08"), 1);
  assert.equal(tracker.countProcessedThisWeek("inspiration", "2026-12-08"), 1);

  // 6. Renaming inside 7-Trash preserves processed status without double counting
  tracker.handleRename("7-Trash/日常1.md", "7-Trash/日常1-重命名.md", new Date(2026, 11, 9, 9, 0, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-09"), 1);

  // 7. Restoring from 7-Trash back to Inbox revokes processed status
  tracker.handleRename("7-Trash/日常1-重命名.md", "0-Inbox/日常1-重命名.md", new Date(2026, 11, 9, 10, 0, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-09"), 0);

  // 8. Re-moving the same note back into 7-Trash in the same week counts as 1 (never 2!)
  tracker.handleRename("0-Inbox/日常1-重命名.md", "7-Trash/日常1-重命名.md", new Date(2026, 11, 9, 22, 0, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-09"), 1);

  // 9. Restoring from 7-Trash, switching category, then moving to 7-Trash counts 1 in new category, 0 in old
  tracker.handleRename("7-Trash/日常1-重命名.md", "0-Inbox/日常1-重命名.md", new Date(2026, 11, 10, 8, 0, 0));
  tracker.handleRename("0-Inbox/日常1-重命名.md", "0-Inbox/创作灵感/日常1-重命名.md", new Date(2026, 11, 10, 8, 5, 0));
  tracker.handleRename("0-Inbox/创作灵感/日常1-重命名.md", "7-Trash/日常1-重命名.md", new Date(2026, 11, 10, 21, 0, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-10"), 0);
  assert.equal(tracker.countProcessedThisWeek("inspiration", "2026-12-10"), 2);

  // 10. Ordinary Inbox note processed this week (even if created months ago)
  tracker.handleRename("0-Inbox/历史旧笔记.md", "7-Trash/历史旧笔记.md", new Date(2026, 11, 10, 21, 30, 0));
  assert.equal(tracker.countProcessedThisWeek("inbox", "2026-12-10"), 1);

  // 11. Move event log contains noteId, sourceFolder, targetFolder, movedAt
  assert.ok(tracker.events.length >= 6);
  const lastEvent = tracker.events.at(-1);
  assert.ok(typeof lastEvent.noteId === "string" && lastEvent.noteId.length > 0);
  assert.equal(lastEvent.sourceFolder, "0-Inbox");
  assert.equal(lastEvent.targetFolder, "7-Trash");
  assert.equal(lastEvent.movedAt, "2026-12-10 21:30:00");
  assert.equal(lastEvent.action, "processed");

  // 12. Persistence across Obsidian restart + restore AFTER restart still revokes + weekly boundary reset
  await tracker.saveChain;
  const restarted = new InboxMoveTracker();
  restarted.load(savedPluginData);
  assert.equal(restarted.countProcessedThisWeek("inbox", "2026-12-13"), 1); // Sunday same week
  assert.equal(restarted.countProcessedThisWeek("inspiration", "2026-12-13"), 2);
  assert.equal(restarted.countProcessedThisWeek("inbox", "2026-12-14"), 0); // Monday next week
  assert.equal(restarted.countProcessedThisWeek("inspiration", "2026-12-14"), 0);

  // Restore after restart revokes processed count
  restarted.handleRename("7-Trash/历史旧笔记.md", "0-Inbox/历史旧笔记.md", new Date(2026, 11, 11, 9, 0, 0));
  assert.equal(restarted.countProcessedThisWeek("inbox", "2026-12-11"), 0);

  // Emptying a processed file from 7-Trash keeps completed count for that week & frees filename
  restarted.handleDelete("7-Trash/跨类.md");
  assert.equal(restarted.countProcessedThisWeek("inspiration", "2026-12-11"), 2);
  // A brand new note with the same filename moved to 7-Trash gets a new noteId and counts properly
  restarted.handleRename("0-Inbox/创作灵感/跨类.md", "7-Trash/跨类.md", new Date(2026, 11, 11, 20, 0, 0));
  assert.equal(restarted.countProcessedThisWeek("inspiration", "2026-12-11"), 3);

  // Dual Dashboard stats + sorting (recent 5) + exact homepage layout order + UI interactions + modal
  const listFiles = [
    new TFile("0-Inbox/日常旧.md", { ctime: new Date(2026, 10, 20, 10, 0).getTime() }),
    new TFile("0-Inbox/日常本周1.md", { ctime: new Date(2026, 11, 7, 14, 0).getTime() }),
    new TFile("0-Inbox/日常本周2.md", { ctime: new Date(2026, 11, 8, 12, 0).getTime() }),
    new TFile("0-Inbox/创作灵感/旧灵感1.md", { ctime: new Date(2026, 11, 1, 9, 0).getTime() }),
    new TFile("0-Inbox/创作灵感/旧灵感2.md", { ctime: new Date(2026, 11, 6, 22, 0).getTime() }),
    new TFile("0-Inbox/创作灵感/本周A.md", { ctime: new Date(2026, 11, 7, 8, 30).getTime() }),
    new TFile("0-Inbox/创作灵感/本周B.md", { ctime: new Date(2026, 11, 8, 9, 15).getTime() }),
    new TFile("0-Inbox/创作灵感/本周C.md", { ctime: new Date(2026, 11, 8, 10, 20).getTime() }),
    new TFile("0-Inbox/创作灵感/本周D.md", { ctime: new Date(2026, 11, 8, 11, 40).getTime() }),
  ];
  const fmMap = new Map([
    ["0-Inbox/日常旧.md", { created: "2026-11-20 10:00" }],
    ["0-Inbox/日常本周1.md", { created: "2026-12-07 14:00" }],
    ["0-Inbox/日常本周2.md", { created: "2026-12-08 12:00" }],
    ["0-Inbox/创作灵感/旧灵感1.md", { created: "2026-12-01 09:00" }],
    ["0-Inbox/创作灵感/旧灵感2.md", { created: "2026-12-06 22:00" }],
    ["0-Inbox/创作灵感/本周A.md", { created: "2026-12-07 08:30" }],
    ["0-Inbox/创作灵感/本周B.md", { created: "2026-12-08 09:15" }],
    ["0-Inbox/创作灵感/本周C.md", { created: "2026-12-08 10:20" }],
    ["0-Inbox/创作灵感/本周D.md", { created: "2026-12-08 11:40" }],
  ]);
  const trackerForStats = new InboxMoveTracker();
  trackerForStats.load(null);
  trackerForStats.handleRename("0-Inbox/创作灵感/已移入回收站.md", "7-Trash/已移入回收站.md", new Date(2026, 11, 8, 21, 0));
  trackerForStats.handleRename("0-Inbox/普通已移入回收站1.md", "7-Trash/普通已移入回收站1.md", new Date(2026, 11, 8, 21, 5));
  trackerForStats.handleRename("0-Inbox/普通已移入回收站2.md", "7-Trash/普通已移入回收站2.md", new Date(2026, 11, 8, 21, 6));
  const stats = computeDashboardStats(listFiles, (f) => fmMap.get(f.path), trackerForStats, "2026-12-08");
  assert.equal(stats.inspiration.totalPending, 6);
  assert.equal(stats.inspiration.weekPending, 4);
  assert.equal(stats.inspiration.weekProcessed, 1);
  assert.equal(stats.inspiration.recent.length, 5);
  assert.deepEqual(stats.inspiration.recent.map((x) => x.title), ["本周D", "本周C", "本周B", "本周A", "旧灵感2"]);
  assert.equal(stats.inbox.totalPending, 3);
  assert.equal(stats.inbox.weekPending, 2);
  assert.equal(stats.inbox.weekProcessed, 2);
  assert.equal(formatInspirationTime(stats.inspiration.recent[0].created, "2026-12-08"), "12-08 11:40");
  assert.equal(formatInspirationTime(parseNoteCreated(null, { created: "2025-11-02 20:15" }), "2026-12-08"), "2025-11-02 20:15");

  // UI board test: verify exact top-to-bottom section order & interactions
  const openedLinks = [];
  let failCapture = false;
  const boardContainer = new Element("div");
  const mockPlugin = {
    inspirationViews: new Set(),
    app: {
      workspace: {
        openLinkText: async (path, sourcePath, newLeaf) => { openedLinks.push({ path, sourcePath, newLeaf }); },
      },
    },
    captureInspiration: async () => {
      if (failCapture) throw new Error("disk full");
      const file = new TFile("0-Inbox/创作灵感/新捕捉.md", { ctime: new Date(2026, 11, 8, 12, 5).getTime() });
      listFiles.push(file);
      fmMap.set(file.path, { created: "2026-12-08 12:05" });
      return file;
    },
    readDashboardSummary: () => computeDashboardStats(listFiles, (f) => fmMap.get(f.path), trackerForStats, "2026-12-08"),
  };
  const board = new InspirationBoard(boardContainer, mockPlugin, "主页.md");
  board.onload();
  assert.equal(board.textarea.attrs.placeholder, INSPIRATION_PLACEHOLDER);

  // Verify exact top-to-bottom visual order: 捕捉创作灵感 -> 创作灵感看板 -> 待创作灵感 -> Inbox 处理看板
  const allNodes = boardContainer.descendants();
  const idxCapture = allNodes.findIndex((n) => n.text === "捕捉创作灵感");
  const idxInspStats = allNodes.findIndex((n) => n.text === "创作灵感看板");
  const idxPendingList = allNodes.findIndex((n) => n.text === "待创作灵感");
  const idxInboxBoard = allNodes.findIndex((n) => n.text === "Inbox 处理看板");
  assert.ok(idxCapture >= 0 && idxCapture < idxInspStats && idxInspStats < idxPendingList && idxPendingList < idxInboxBoard);

  // Verify Inbox board displays its own 3 numbers (3, 2, 2)
  const inboxNumbers = board.inboxStatsEl.descendants().filter((n) => n.classes.includes("wh-metric-value")).map((n) => n.children[0].text);
  assert.deepEqual(inboxNumbers, ["3", "2", "2"]);
  const inspNumbers = board.inspirationStatsEl.descendants().filter((n) => n.classes.includes("wh-metric-value")).map((n) => n.children[0].text);
  assert.deepEqual(inspNumbers, ["6", "4", "1"]);

  // Failure keeps user input intact
  failCapture = true;
  board.textarea.value = "这段话不能丢";
  await board.submit();
  assert.equal(board.textarea.value, "这段话不能丢");
  assert.equal(board.feedbackError, true);

  // Refresh while typing must NOT wipe draft
  board.refresh();
  assert.equal(board.textarea.value, "这段话不能丢");

  // Ctrl+Enter while IME composing must NOT submit
  failCapture = false;
  let prevented = false;
  board.textarea.dispatch("keydown", {
    ctrlKey: true, key: "Enter", isComposing: true,
    preventDefault: () => { prevented = true; }, stopPropagation: () => {},
  });
  assert.equal(prevented, false);
  assert.equal(board.textarea.value, "这段话不能丢");

  // Successful save clears textarea and refreshes inspiration counts without touching ordinary Inbox counts
  await board.submit();
  assert.equal(board.textarea.value, "");
  assert.equal(board.feedbackError, false);
  assert.deepEqual(
    board.inspirationStatsEl.descendants().filter((n) => n.classes.includes("wh-metric-value")).map((n) => n.children[0].text),
    ["7", "5", "1"]
  );
  assert.deepEqual(
    board.inboxStatsEl.descendants().filter((n) => n.classes.includes("wh-metric-value")).map((n) => n.children[0].text),
    ["3", "2", "2"]
  );
  const firstItem = boardContainer.descendants().find((n) => n.classes.includes("ib-item"));
  assert.equal(firstItem.attrs["data-href"], "0-Inbox/创作灵感/新捕捉.md");
  firstItem.onclick({ preventDefault() {}, stopPropagation() {}, ctrlKey: false, metaKey: false });
  assert.equal(openedLinks.at(-1).path, "0-Inbox/创作灵感/新捕捉.md");

  // AllInspirationsModal displays all 7 pending items
  const modal = new AllInspirationsModal(mockPlugin.app, mockPlugin, "主页.md");
  modal.open();
  const modalItems = modal.contentEl.descendants().filter((n) => n.classes.includes("ib-item"));
  assert.equal(modalItems.length, 7);
  modalItems[0].onclick({ preventDefault() {}, ctrlKey: false, metaKey: false });
  assert.equal(modal.closed, true);

  console.log("PASS: capture, unified Trash move-event tracker, dual Inbox & Inspiration boards, weekly boundaries, pending list, and modal");
}
verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
