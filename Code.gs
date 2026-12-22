const CACHE_TTL = 21600;
const VALID_LEVELS = ['団員', '予定管理者', 'システム管理者'];
const SYSTEM_ADMIN_NAME = 'システム管理者';
const INITIAL_ADMIN_PASSWORD = 'gam1234';
const ADMIN_LOGIN_ID = 'gam-administrator';

const SHEETS = {
  CONFIG: '設定',
  MEMBERS: '団員マスター',
  SECTIONS: 'セクションマスター',
  PARTS: 'パートマスター',
  ICONS: 'アイコンマスター',
  ACTIVITIES: '活動内容マスター',
  VENUES: '場所マスター',
  FORMATIONS: 'フォーメーションマスター',
  SCHEDULE: '予定別出欠',
  LOGS: 'アクセスログ',
};

const DEFAULT_CONFIG_ROWS = [
  ['orgCode', 'GAM', '団体略称（ヘッダーに表示）'],
  ['orgName', '練習出欠管理', '団体名（ページタイトル・ヘッダーに表示）'],
  ['appTitle', '練習出欠', 'アプリ種別名'],
  ['roles', '団長,パートリーダー,事務局,実行委員', '役職の選択肢（カンマ区切り）'],
  ['leaderRole', 'パートリーダー', '各パート先頭表示および★マークを付与する役職名'],
  ['timePresets', '09:00〜12:00,13:00〜17:00', '予定登録の時間プリセット（カンマ区切り）'],
  ['directoryRevision', '0', '団員マスターのリビジョン番号（自動管理）'],
  ['iconsRevision', '0', 'アイコンマスターのリビジョン番号（自動管理）'],
  ['setupCompleted', 'false', '初回セットアップ完了フラグ（true / false）'],
];

const DEFAULT_MEMBER_ROWS = [
  ['', SYSTEM_ADMIN_NAME, '', 'システム管理者', '', ''],
];

const DEFAULT_SECTION_ROWS = [
  ['木管'],
  ['金管'],
  ['打'],
];

// [セクション, パート, アイコンキー, 表示順]。アイコンは icons.html に同梱した SVG。
const DEFAULT_PART_ROWS = [
  ['木管', 'Ob', 'ob', 1],
  ['木管', 'Cl', 'cl', 2],
  ['木管', 'Fl', 'fl', 3],
  ['木管', 'Sax', 'sax', 4],
  ['金管', 'Tub', 'tub', 5],
  ['金管', 'Eup', 'eup', 6],
  ['金管', 'Hr', 'hr', 7],
  ['金管', 'Tb', 'tb', 8],
  ['金管', 'Tp', 'tp', 9],
  ['打', 'Per', 'per', 10],
];
// 旧版の略称（Sx/Tu/Eu/Pe など）でも同梱アイコンを割り当てる。パート名自体は変更しない。
const LEGACY_ICON_ALIASES = { sx: 'sax', tu: 'tub', eu: 'eup', euph: 'eup', pe: 'per', perc: 'per' };
function bundledIconKeyFor_(part, bundled) {
  const lower = String(part || '').trim().toLowerCase();
  const key = LEGACY_ICON_ALIASES[lower] || lower;
  return bundled[key] ? key : '';
}
const PARTS_HEADER = ['セクション', 'パート', 'アイコンキー', '表示順'];
const ICONS_CACHE_PREFIX = 'icons:';

const DEFAULT_ACTIVITY_ROWS = [
  ['練習'],
];

const DEFAULT_VENUE_ROWS = [
  ['生涯学習センター'],
];

const DEFAULT_PUBLIC_CONFIG = {
  orgCode: 'GAM',
  orgName: '練習出欠管理',
  appTitle: '練習出欠',
  adminLoginId: ADMIN_LOGIN_ID,
  setupCompleted: false,
  adminCodeIssued: false,
};
// CacheService は1キー100KBまで。日本語は1文字最大3バイトなので30000文字ごとに分割して保存する。
const CACHE_CHUNK_CHARS = 30000;
const CACHE_MAX_CHUNKS = 60;
const DAYS_GEN_PREFIX = 'daysgen:';

function cachePutLarge_(cache, key, json) {
  if (json.length <= CACHE_CHUNK_CHARS) {
    cache.put(key, json, CACHE_TTL);
    return true;
  }
  const parts = [];
  for (let i = 0; i < json.length; ) {
    let end = Math.min(i + CACHE_CHUNK_CHARS, json.length);
    const code = json.charCodeAt(end - 1);
    // サロゲートペアを分断しない。
    if (end < json.length && code >= 0xd800 && code <= 0xdbff) end--;
    parts.push(json.slice(i, end));
    i = end;
  }
  if (parts.length > CACHE_MAX_CHUNKS) {
    cache.remove(key);
    return false;
  }
  // 書き込みごとに別名の分割キーを使い、古い断片と混ざらないようにする。
  const stamp = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  const chunks = {};
  parts.forEach((s, i) => (chunks[key + ':' + stamp + ':' + i] = s));
  cache.putAll(chunks, CACHE_TTL);
  cache.put(key, '#chunks:' + stamp + ':' + parts.length, CACHE_TTL);
  return true;
}

function cacheGetLarge_(cache, keys) {
  const heads = cache.getAll(keys);
  const out = {};
  const pending = {};
  const chunkKeys = [];
  for (const key of keys) {
    const head = heads[key];
    if (head === null || head === undefined) continue;
    const m = /^#chunks:([0-9a-f]+):(\d+)$/.exec(head);
    if (!m) {
      out[key] = head;
      continue;
    }
    const list = [];
    for (let i = 0; i < Number(m[2]); i++) list.push(key + ':' + m[1] + ':' + i);
    pending[key] = list;
    chunkKeys.push(...list);
  }
  if (chunkKeys.length) {
    const got = cache.getAll(chunkKeys);
    for (const [key, list] of Object.entries(pending)) {
      // 断片が1つでも追い出されていればキャッシュなしとして扱う。
      if (list.every((k) => typeof got[k] === 'string')) out[key] = list.map((k) => got[k]).join('');
    }
  }
  return out;
}

// 同じ実行中は getSheetByName の結果を使い回す（見つからない場合は毎回確認する）。
const SHEET_MEMO_ = new WeakMap();
function sheet_(book, name) {
  let memo = SHEET_MEMO_.get(book);
  if (!memo) {
    memo = {};
    SHEET_MEMO_.set(book, memo);
  }
  if (!memo[name]) memo[name] = book.getSheetByName(name);
  return memo[name];
}

function safeInlineJson_(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) =>
    '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

function splitCsvList_(text) {
  return String(text || '')
    .split(/[,、]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function publicConfig_(config, props) {
  const c = config || DEFAULT_PUBLIC_CONFIG;
  const adminCodeIssued = !!(props && props['issued_' + SYSTEM_ADMIN_NAME]);
  return {
    orgCode: c.orgCode !== undefined ? String(c.orgCode).trim() : DEFAULT_PUBLIC_CONFIG.orgCode,
    orgName: c.orgName || DEFAULT_PUBLIC_CONFIG.orgName,
    appTitle: c.appTitle !== undefined ? String(c.appTitle).trim() : DEFAULT_PUBLIC_CONFIG.appTitle,
    adminLoginId: ADMIN_LOGIN_ID,
    setupCompleted: !!c.setupCompleted,
    adminCodeIssued,
  };
}

function pageTitle_(config) {
  const c = publicConfig_(config);
  return !c.appTitle || c.orgName === c.appTitle ? c.orgName : c.orgName + ' ' + c.appTitle;
}

function mergeUniqueLists_(baseList, extraList) {
  const seen = new Set();
  const out = [];
  for (const raw of [...(baseList || []), ...(extraList || [])]) {
    const val = String(raw || '').trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function defaultPartsList_() {
  return DEFAULT_PART_ROWS.map(([section, part, iconKey, order]) => ({ section, part, iconKey, order }));
}

function doGet() {
  const start = Date.now();
  const p = PropertiesService.getScriptProperties();
  const props = p.getProperties();
  const boot = {
    config: publicConfig_(DEFAULT_PUBLIC_CONFIG, props),
    sections: DEFAULT_SECTION_ROWS.map(([name]) => name),
    parts: defaultPartsList_(),
    activities: DEFAULT_ACTIVITY_ROWS.map(([name]) => name),
    venues: DEFAULT_VENUE_ROWS.map(([name]) => name),
    roles: splitCsvList_(DEFAULT_CONFIG_ROWS[3][1]),
    leaderRole: DEFAULT_CONFIG_ROWS[4][1],
    timePresets: splitCsvList_(DEFAULT_CONFIG_ROWS[5][1]),
    calendar: JSON.parse(props.jpHolidayCache || 'null'),
  };
  if (props.book) {
    try {
      const master = getMaster_(p, props.book, false);
      if (master) {
        boot.config = publicConfig_(master.config, props);
        boot.sections = master.sections;
        boot.parts = master.parts;
        boot.activities = master.activities;
        boot.venues = master.venues;
        boot.roles = master.config.roles;
        boot.leaderRole = master.config.leaderRole;
        boot.timePresets = master.config.timePresets;
      }
    } catch (err) {
      console.warn('doGet 公開設定の読み込みを省略', err.message);
    }
  }
  const html = HtmlService.createHtmlOutputFromFile('index')
    .getContent()
    .replace('/*__BOOT__*/null', () => safeInlineJson_(boot));
  const page = HtmlService.createHtmlOutput(html)
    .setTitle(pageTitle_(boot.config))
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  console.log('doGet HTML作成 ' + (Date.now() - start) + ' ms');
  return page;
}

function readBundledIcons_() {
  try {
    const raw = HtmlService.createHtmlOutputFromFile('icons').getContent();
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    return {};
  }
}

function readIconsSheet_(book) {
  const sheet = sheet_(book, SHEETS.ICONS);
  if (!sheet) return null;
  const icons = {};
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const key = String(rows[i][0] || '').trim().toLowerCase();
    const dataUrl = String(rows[i][1] || '').trim();
    if (key && dataUrl) icons[key] = dataUrl;
  }
  return icons;
}

function writeIconsSheet_(book, iconsMap) {
  let sheet = sheet_(book, SHEETS.ICONS);
  if (!sheet) {
    sheet = createSheetWithHeader_(book, SHEETS.ICONS, ['アイコンキー', 'データ'], [], false);
  }
  const entries = Object.entries(iconsMap || {})
    .filter(([k, v]) => k && v)
    .sort(([a], [b]) => a.localeCompare(b));
  const rows = [['アイコンキー', 'データ'], ...entries];
  const prevLast = sheet.getLastRow();
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  if (prevLast > rows.length) {
    sheet.getRange(rows.length + 1, 1, prevLast - rows.length, 2).clearContent();
  }
}

function cachedIcons_(id) {
  try {
    const key = ICONS_CACHE_PREFIX + id;
    const json = cacheGetLarge_(CacheService.getScriptCache(), [key])[key];
    return json ? JSON.parse(json) : null;
  } catch (err) {
    return null;
  }
}

function cacheIcons_(id, icons) {
  try {
    cachePutLarge_(CacheService.getScriptCache(), ICONS_CACHE_PREFIX + id, JSON.stringify(icons));
  } catch (err) {
    console.warn('アイコンキャッシュを省略', err.message);
  }
}

// ログイン前のデモでも使うため認証不要（アイコン画像のみ返す）。
function getDisplayIcons() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('book');
  if (id) {
    const cached = cachedIcons_(id);
    if (cached) return cached;
    try {
      const book = SpreadsheetApp.openById(id);
      const fromSheet = readIconsSheet_(book);
      if (fromSheet !== null) {
        cacheIcons_(id, fromSheet);
        return fromSheet;
      }
      const bundled = readBundledIcons_();
      const entries = Object.entries(bundled).sort(([a], [b]) => a.localeCompare(b));
      createSheetWithHeader_(book, SHEETS.ICONS, ['アイコンキー', 'データ'], entries, false);
      SpreadsheetApp.flush();
      cacheIcons_(id, bundled);
      return bundled;
    } catch (err) {
      console.warn('アイコンシートの読み込みに失敗したため同梱アイコンを使用します', err.message);
    }
  }
  return readBundledIcons_();
}

function setupMasterBook() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, true);
    cacheMaster_(id, master);
    console.log('マスターブック準備完了: ' + book.getUrl());
    return { id, url: book.getUrl(), members: master.directory.members.length };
  } finally {
    lock.releaseLock();
  }
}

function clearCache() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('book');
  const cache = CacheService.getScriptCache();
  const keys = [];
  if (id) keys.push('days:' + id, 'master:' + id, ICONS_CACHE_PREFIX + id, DAYS_GEN_PREFIX + id);
  if (keys.length) cache.removeAll(keys);
  console.log('キャッシュをクリアしました');
}

function createSheetWithHeader_(book, name, headers, rows, reuseFirst) {
  let sheet = null;
  if (reuseFirst) {
    const first = book.getSheets()[0];
    if (first && !first.getDataRange().getValues().some((r) => r.some((v) => v !== ''))) {
      first.setName(name);
      sheet = first;
    }
  }
  if (!sheet) sheet = book.insertSheet(name);
  const all = [headers, ...(rows || [])];
  sheet.getRange(1, 1, all.length, headers.length).setValues(all);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sheet.setFrozenRows(1);
  return sheet;
}

function ensureBook_(p, opened) {
  let id = p.getProperty('book');
  let book = null;
  let created = false;
  if (!id) {
    book = SpreadsheetApp.create(DEFAULT_PUBLIC_CONFIG.orgName);
    id = book.getId();
    p.setProperty('book', id);
    created = true;
  } else {
    book = opened || SpreadsheetApp.openById(id);
  }
  ensureMasterSheets_(book, created);
  return { id, book };
}

function ensureMasterSheets_(book, created) {
  let changed = false;

  let configSheet = sheet_(book, SHEETS.CONFIG);
  if (!configSheet) {
    configSheet = createSheetWithHeader_(
      book,
      SHEETS.CONFIG,
      ['キー', '値', '説明'],
      DEFAULT_CONFIG_ROWS,
      created,
    );
    changed = true;
  }

  let membersSheet = sheet_(book, SHEETS.MEMBERS);
  if (!membersSheet) {
    membersSheet = createSheetWithHeader_(
      book,
      SHEETS.MEMBERS,
      ['パート', '氏名', '役職', '権限', '入団日', '在籍'],
      DEFAULT_MEMBER_ROWS,
      false,
    );
    changed = true;
  } else {
    const rows = membersSheet.getDataRange().getValues();
    const hasAdmin = rows.slice(1).some((r) => String(r[1] || '').trim() === SYSTEM_ADMIN_NAME);
    if (!hasAdmin) {
      membersSheet.appendRow(DEFAULT_MEMBER_ROWS[0]);
      changed = true;
    }
  }

  let partsSheet = sheet_(book, SHEETS.PARTS);
  if (!partsSheet) {
    partsSheet = createSheetWithHeader_(book, SHEETS.PARTS, PARTS_HEADER, DEFAULT_PART_ROWS, false);
    changed = true;
  } else if (String(partsSheet.getRange(1, 3).getValue()).trim() === '表示順') {
    // 旧形式（セクション・パート・表示順）にアイコンキー列を追加する。同梱アイコンがあるパートは自動で設定。
    const bundled = readBundledIcons_();
    const legacy = partsSheet
      .getDataRange()
      .getValues()
      .slice(1)
      .map((r, i) => ({ section: String(r[0] || '').trim() || '他', part: String(r[1] || '').trim(), order: Number(r[2]) || i + 1 }))
      .filter((r) => r.part)
      .sort((a, b) => a.order - b.order)
      .map((r) => ({ ...r, iconKey: bundledIconKeyFor_(r.part, bundled) }));
    writePartsSheet_(book, legacy);
    changed = true;
  }

  let sectionsSheet = sheet_(book, SHEETS.SECTIONS);
  if (!sectionsSheet) {
    const initialSections = mergeUniqueLists_(
      DEFAULT_SECTION_ROWS.map(([name]) => name),
      readPartsSheet_(book).map((p) => p.section),
    );
    sectionsSheet = createSheetWithHeader_(
      book,
      SHEETS.SECTIONS,
      ['セクション名'],
      initialSections.map((name) => [name]),
      false,
    );
    changed = true;
  }

  let activitiesSheet = sheet_(book, SHEETS.ACTIVITIES);
  if (!activitiesSheet) {
    activitiesSheet = createSheetWithHeader_(
      book,
      SHEETS.ACTIVITIES,
      ['活動内容'],
      DEFAULT_ACTIVITY_ROWS,
      false,
    );
    changed = true;
  }

  let venuesSheet = sheet_(book, SHEETS.VENUES);
  if (!venuesSheet) {
    venuesSheet = createSheetWithHeader_(
      book,
      SHEETS.VENUES,
      ['場所名'],
      DEFAULT_VENUE_ROWS,
      false,
    );
    changed = true;
  }

  if (!sheet_(book, SHEETS.ICONS)) {
    const iconRows = Object.entries(readBundledIcons_()).sort(([a], [b]) => a.localeCompare(b));
    createSheetWithHeader_(book, SHEETS.ICONS, ['アイコンキー', 'データ'], iconRows, false);
    changed = true;
  }

  if (!sheet_(book, SHEETS.FORMATIONS)) {
    createSheetWithHeader_(
      book,
      SHEETS.FORMATIONS,
      ['フォーメーション名', 'メモ', '配置データ', '更新日時'],
      [],
      false,
    );
    changed = true;
  }

  let scheduleSheet = sheet_(book, SHEETS.SCHEDULE);
  if (!scheduleSheet) {
    scheduleSheet = book.insertSheet(SHEETS.SCHEDULE);
    changed = true;
  }

  let logsSheet = sheet_(book, SHEETS.LOGS);
  if (!logsSheet) {
    logsSheet = createSheetWithHeader_(
      book,
      SHEETS.LOGS,
      ['日時', '種別', '実行者', '詳細'],
      [],
      false,
    );
    changed = true;
  }

  if (changed) SpreadsheetApp.flush();
}

function readConfigSheet_(book) {
  const sheet = sheet_(book, SHEETS.CONFIG);
  const map = {};
  for (const [k, v] of DEFAULT_CONFIG_ROWS) map[k] = v;
  if (sheet) {
    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const key = String(rows[i][0] || '').trim();
      if (!key) continue;
      const val = rows[i][1];
      map[key] = val === null || val === undefined ? '' : String(val).trim();
    }
  }
  const roles = splitCsvList_(map.roles);
  const timePresets = splitCsvList_(map.timePresets);
  const revision = Math.max(0, parseInt(map.directoryRevision, 10) || 0);
  const iconsRevision = Math.max(0, parseInt(map.iconsRevision, 10) || 0);
  const setupCompleted = String(map.setupCompleted || '').toLowerCase() === 'true';
  return {
    orgCode: map.orgCode !== undefined ? map.orgCode : DEFAULT_PUBLIC_CONFIG.orgCode,
    orgName: map.orgName || DEFAULT_PUBLIC_CONFIG.orgName,
    appTitle: map.appTitle !== undefined ? map.appTitle : DEFAULT_PUBLIC_CONFIG.appTitle,
    adminLoginId: ADMIN_LOGIN_ID,
    roles,
    leaderRole: map.leaderRole || '',
    timePresets,
    directoryRevision: revision,
    iconsRevision,
    setupCompleted,
  };
}

function setConfigValue_(book, key, value) {
  setConfigValues_(book, { [key]: value });
}

// 設定シートを1回だけ読み、複数キーをまとめて更新する。
function setConfigValues_(book, values) {
  const sheet = sheet_(book, SHEETS.CONFIG);
  if (!sheet) return;
  const rows = sheet.getDataRange().getValues();
  const pending = new Map(Object.entries(values));
  for (let i = 1; i < rows.length && pending.size; i++) {
    const key = String(rows[i][0] || '').trim();
    if (pending.has(key)) {
      sheet.getRange(i + 1, 2).setValue(pending.get(key));
      pending.delete(key);
    }
  }
  if (pending.size) {
    const extra = [...pending].map(([k, v]) => [k, v, '']);
    sheet.getRange(rows.length + 1, 1, extra.length, 3).setValues(extra);
  }
}

function normalizeDateString_(val) {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, 'Asia/Tokyo', 'yyyy-MM-dd');
  }
  const s = String(val).trim().replace(/\//g, '-');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const key = [y, String(mo).padStart(2, '0'), String(d).padStart(2, '0')].join('-');
  return new Date(Date.UTC(y, mo - 1, d)).toISOString().slice(0, 10) === key ? key : '';
}

function memberTenureFormula_(rowNum) {
  const ref = 'E' + rowNum;
  return (
    '=IF(' +
    ref +
    '="","",IF(' +
    ref +
    '>TODAY(),"入団予定",DATEDIF(' +
    ref +
    ',TODAY(),"Y")&"年"&(TODAY()-EDATE(' +
    ref +
    ',DATEDIF(' +
    ref +
    ',TODAY(),"Y")*12)+1)&"日目"))'
  );
}

function readMembersSheet_(book, revision) {
  const sheet = sheet_(book, SHEETS.MEMBERS);
  const members = [];
  if (sheet) {
    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const part = String(rows[i][0] || '').trim();
      const name = String(rows[i][1] || '').trim();
      if (!name) continue;
      const jobs = String(rows[i][2] || '')
        .split(/[,、・]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const rawLevel = String(rows[i][3] || '').trim();
      const level = name === SYSTEM_ADMIN_NAME
        ? 'システム管理者'
        : VALID_LEVELS.includes(rawLevel)
          ? rawLevel
          : '団員';
      const joined = name === SYSTEM_ADMIN_NAME ? '' : normalizeDateString_(rows[i][4]);
      members.push({ part: name === SYSTEM_ADMIN_NAME ? '' : part, name, jobs, level, joined });
    }
  }
  if (!members.some((m) => m.name === SYSTEM_ADMIN_NAME)) {
    members.unshift({ part: '', name: SYSTEM_ADMIN_NAME, jobs: [], level: 'システム管理者', joined: '' });
  }
  return { members, revision };
}

function writeMembersSheet_(book, members) {
  const sheet = sheet_(book, SHEETS.MEMBERS);
  const rows = [
    ['パート', '氏名', '役職', '権限', '入団日', '在籍'],
    ...members.map((m, i) => {
      const isSysAdmin = m.name === SYSTEM_ADMIN_NAME;
      return [
        isSysAdmin ? '' : m.part,
        m.name,
        (m.jobs || []).join(','),
        isSysAdmin ? 'システム管理者' : m.level || '団員',
        isSysAdmin ? '' : m.joined || '',
        isSysAdmin ? '' : memberTenureFormula_(i + 2),
      ];
    }),
  ];
  const prevLast = sheet.getLastRow();
  sheet.getRange(1, 1, rows.length, 6).setValues(rows);
  if (prevLast > rows.length) {
    sheet.getRange(rows.length + 1, 1, prevLast - rows.length, 6).clearContent();
  }
}

function readPartsSheet_(book) {
  const sheet = sheet_(book, SHEETS.PARTS);
  const parts = [];
  if (sheet) {
    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const section = String(rows[i][0] || '').trim();
      const part = String(rows[i][1] || '').trim();
      if (!part) continue;
      const iconKey = String(rows[i][2] || '').trim().toLowerCase();
      const rawOrder = Number(rows[i][3]);
      const order = Number.isFinite(rawOrder) && rows[i][3] !== '' ? rawOrder : i;
      parts.push({ section: section || '他', part, iconKey, order });
    }
  }
  parts.sort((a, b) => a.order - b.order);
  return parts;
}

function writePartsSheet_(book, parts) {
  let sheet = sheet_(book, SHEETS.PARTS);
  if (!sheet) {
    sheet = createSheetWithHeader_(book, SHEETS.PARTS, PARTS_HEADER, [], false);
  }
  const rows = [PARTS_HEADER, ...parts.map((p, i) => [p.section || '他', p.part, p.iconKey || '', i + 1])];
  const prevLast = sheet.getLastRow();
  sheet.getRange(1, 1, rows.length, 4).setValues(rows);
  if (prevLast > rows.length) {
    sheet.getRange(rows.length + 1, 1, prevLast - rows.length, 4).clearContent();
  }
}

function readListSheet_(book, sheetName) {
  const sheet = sheet_(book, sheetName);
  const names = new Set();
  if (sheet) {
    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const name = String(rows[i][0] || '').trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

function writeListSheet_(book, sheetName, header, items) {
  let sheet = sheet_(book, sheetName);
  if (!sheet) {
    sheet = createSheetWithHeader_(book, sheetName, [header], [], false);
  }
  const rows = [[header], ...items.map((name) => [name])];
  const prevLast = sheet.getLastRow();
  sheet.getRange(1, 1, rows.length, 1).setValues(rows);
  if (prevLast > rows.length) {
    sheet.getRange(rows.length + 1, 1, prevLast - rows.length, 1).clearContent();
  }
}

function appendUniqueMasterItem_(book, sheetName, header, list, value) {
  const name = String(value || '').trim();
  if (!name || list.includes(name)) return false;
  let sheet = sheet_(book, sheetName);
  if (!sheet) sheet = createSheetWithHeader_(book, sheetName, [header], [], false);
  sheet.appendRow([name]);
  list.push(name);
  return true;
}

// ensured: 直前に ensureBook_ でシートを確認済みなら true（二重確認を省く）。
function applyPartRenames_(book, id, config, directory, renameMap) {
  let membersChanged = false;
  const updatedDays = {};
  if (!renameMap || !renameMap.size) return { membersChanged, updatedDays };
  for (const m of directory.members) {
    const next = renameMap.get(String(m.part || '').trim().toLowerCase());
    if (next && m.part !== next) {
      m.part = next;
      membersChanged = true;
    }
  }
  if (membersChanged) {
    directory.revision++;
    config.directoryRevision = directory.revision;
    writeMembersSheet_(book, directory.members);
    setConfigValue_(book, 'directoryRevision', String(directory.revision));
  }
  const sheet = sheet_(book, SHEETS.SCHEDULE);
  if (sheet && sheet.getLastRow() > 0) {
    const values = sheet.getDataRange().getValues();
    const changedRows = [];
    for (let i = 0; i < values.length; i++) {
      const raw = values[i][0];
      if (!raw) continue;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        continue;
      }
      const [day, list] = parsed;
      if (!Array.isArray(list)) continue;
      let dayChanged = false;
      for (const ev of list) {
        if (!Array.isArray(ev.guests)) continue;
        for (const g of ev.guests) {
          const next = renameMap.get(String(g.part || '').trim().toLowerCase());
          if (next && g.part !== next) {
            g.part = next;
            dayChanged = true;
          }
        }
      }
      if (dayChanged) {
        changedRows.push([i + 1, JSON.stringify([day, list])]);
        updatedDays[day] = list;
      }
    }
    for (const [rowNum, json] of changedRows) {
      sheet.getRange(rowNum, 1).setValue(json);
    }
    if (changedRows.length && id) {
      try {
        dropDaysCache_(id);
      } catch (e) {}
    }
  }
  return { membersChanged, updatedDays };
}

function validateFormationItems_(items) {
  if (!Array.isArray(items) || items.length > 150)
    throw Error('配置アイテムは150件以内で指定してください');
  return items.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') throw Error('配置データの形式を確認してください');
    const kind = raw.kind === 'prop' ? 'prop' : 'icon';
    const key = String(raw.key || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(key)) throw Error('配置アイコンキーを確認してください');
    const isNoteBox = kind === 'prop' && key === 'note_box';
    const label = isNoteBox
      ? String(raw.label || '')
          .replace(/\r\n?/g, '\n')
          .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
          .trim()
          .slice(0, 600)
      : String(raw.label || '')
          .replace(/[\r\n]+/g, ' ')
          .trim()
          .slice(0, 32);
    const x = Math.min(98, Math.max(2, Math.round((Number(raw.x) || 50) * 10) / 10));
    const y = Math.min(98, Math.max(2, Math.round((Number(raw.y) || 50) * 10) / 10));
    const scale = Math.min(2.4, Math.max(0.5, Math.round((Number(raw.scale) || 1) * 100) / 100));
    const rot = ((Math.round(Number(raw.rot) || 0) % 360) + 360) % 360;
    const item = {
      id: String(raw.id || 'f' + (idx + 1)).slice(0, 24),
      kind,
      key,
      label,
      x,
      y,
      scale,
      rot,
    };
    if (raw.w !== undefined && raw.w !== null && raw.w !== '') {
      item.w = Math.min(98, Math.max(6, Math.round(Number(raw.w) * 10) / 10));
    }
    if (raw.h !== undefined && raw.h !== null && raw.h !== '') {
      item.h = Math.min(90, Math.max(4, Math.round(Number(raw.h) * 10) / 10));
    }
    if (raw.member !== undefined && raw.member !== null && String(raw.member).trim()) {
      item.member = String(raw.member).trim().slice(0, 48);
    }
    return item;
  });
}

function readFormationsSheet_(book) {
  const sheet = sheet_(book, SHEETS.FORMATIONS);
  const list = [];
  if (!sheet || sheet.getLastRow() < 2) return list;
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const name = String(rows[i][0] || '').trim();
    if (!name) continue;
    const memo = String(rows[i][1] || '').trim();
    let items = [];
    try {
      const parsed = JSON.parse(String(rows[i][2] || '[]'));
      if (Array.isArray(parsed)) items = parsed;
    } catch (e) {}
    const updatedAt = rows[i][3] instanceof Date
      ? Utilities.formatDate(rows[i][3], 'Asia/Tokyo', 'yyyy-MM-dd HH:mm')
      : String(rows[i][3] || '').trim();
    list.push({ name, memo, items, updatedAt });
  }
  return list;
}

function writeFormationsSheet_(book, formations) {
  let sheet = sheet_(book, SHEETS.FORMATIONS);
  if (!sheet) {
    sheet = createSheetWithHeader_(
      book,
      SHEETS.FORMATIONS,
      ['フォーメーション名', 'メモ', '配置データ', '更新日時'],
      [],
      false,
    );
  }
  const rows = [
    ['フォーメーション名', 'メモ', '配置データ', '更新日時'],
    ...(formations || []).map((f) => [
      f.name,
      f.memo || '',
      JSON.stringify(f.items || []),
      f.updatedAt || '',
    ]),
  ];
  const prevLast = sheet.getLastRow();
  sheet.getRange(1, 1, rows.length, 4).setValues(rows);
  if (prevLast > rows.length) {
    sheet.getRange(rows.length + 1, 1, prevLast - rows.length, 4).clearContent();
  }
}

function applyFormationRename_(book, id, oldName, newName) {
  const updatedDays = {};
  if (!oldName || !newName || oldName === newName) return updatedDays;
  const sheet = sheet_(book, SHEETS.SCHEDULE);
  if (!sheet || sheet.getLastRow() < 1) return updatedDays;
  const values = sheet.getDataRange().getValues();
  const changedRows = [];
  for (let i = 0; i < values.length; i++) {
    const raw = values[i][0];
    if (!raw) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      continue;
    }
    const [day, list] = parsed;
    if (!Array.isArray(list)) continue;
    let dayChanged = false;
    for (const ev of list) {
      if (ev.formation === oldName) {
        ev.formation = newName;
        dayChanged = true;
      }
    }
    if (dayChanged) {
      changedRows.push([i + 1, JSON.stringify([day, list])]);
      updatedDays[day] = list;
    }
  }
  for (const [rowNum, json] of changedRows) {
    sheet.getRange(rowNum, 1).setValue(json);
  }
  if (changedRows.length && id) {
    try {
      dropDaysCache_(id);
    } catch (e) {}
  }
  return updatedDays;
}

function loadMasterFromBook_(book, ensured) {
  if (!ensured) ensureMasterSheets_(book, false);
  const config = readConfigSheet_(book);
  const directory = readMembersSheet_(book, config.directoryRevision);
  const sections = readListSheet_(book, SHEETS.SECTIONS);
  const parts = readPartsSheet_(book);
  const activities = readListSheet_(book, SHEETS.ACTIVITIES);
  const venues = readListSheet_(book, SHEETS.VENUES);
  const formations = readFormationsSheet_(book);
  return { config, directory, sections, parts, activities, venues, formations };
}

function validMaster_(parsed) {
  return parsed &&
    Array.isArray(parsed.activities) &&
    Array.isArray(parsed.sections) &&
    Array.isArray(parsed.formations) &&
    parsed.config &&
    'iconsRevision' in parsed.config
    ? parsed
    : null;
}

function cachedMaster_(id) {
  try {
    const key = 'master:' + id;
    const json = cacheGetLarge_(CacheService.getScriptCache(), [key])[key];
    return json ? validMaster_(JSON.parse(json)) : null;
  } catch (err) {
    return null;
  }
}

function cacheMaster_(id, master) {
  try {
    cachePutLarge_(CacheService.getScriptCache(), 'master:' + id, JSON.stringify(master));
  } catch (err) {
    console.warn('マスターキャッシュを省略', err.message);
  }
}

function getMaster_(p, id, allowCreate) {
  if (id) {
    const cached = cachedMaster_(id);
    if (cached) return cached;
  }
  if (!id && !allowCreate) return null;
  const book = id ? SpreadsheetApp.openById(id) : ensureBook_(p).book;
  const bookId = id || book.getId();
  const master = loadMasterFromBook_(book, !id);
  cacheMaster_(bookId, master);
  return master;
}

function appendLog_(book, type, actorName, detail) {
  if (!book) return;
  try {
    let sheet = sheet_(book, SHEETS.LOGS);
    if (!sheet) {
      sheet = createSheetWithHeader_(
        book,
        SHEETS.LOGS,
        ['日時', '種別', '実行者', '詳細'],
        [],
        false,
      );
    }
    const ts = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
    sheet.appendRow([ts, type, actorName || '', detail || '']);
  } catch (err) {
    console.warn('アクセスログの記録を省略', err.message);
  }
}

function appendLogById_(id, type, actorName, detail) {
  if (!id) return;
  try {
    appendLog_(SpreadsheetApp.openById(id), type, actorName, detail);
  } catch (err) {
    console.warn('アクセスログの記録を省略', err.message);
  }
}

function buildSetupStatus_(props, p, directory, config) {
  const allProps = props || p.getProperties();
  const adminCodeIssued = !!allProps['issued_' + SYSTEM_ADMIN_NAME];
  const regularMembers = directory.members.filter((m) => m.name !== SYSTEM_ADMIN_NAME && m.part);
  const issuedMembers = regularMembers
    .filter((m) => !!allProps['issued_' + m.name])
    .map((m) => m.name);
  return {
    adminCodeIssued,
    regularMemberCount: regularMembers.length,
    issuedMemberCount: issuedMembers.length,
    issuedMembers,
    completed: !!config.setupCompleted,
    canStart: adminCodeIssued && regularMembers.length >= 1 && issuedMembers.length >= 1,
  };
}

function memberView_(directory, admin, props, p, config) {
  const { members, revision } = directory;
  const view = {
    roster: members.map((m) => [m.part, m.name, '']),
    roles: Object.fromEntries(members.map((m) => [m.name, m.jobs])),
    joined: Object.fromEntries(members.map((m) => [m.name, m.joined || ''])),
    levels: admin ? Object.fromEntries(members.map((m) => [m.name, m.level])) : {},
    revision,
  };
  if (admin && config) {
    view.setup = buildSetupStatus_(props, p, directory, config);
  }
  return view;
}

function revokeCode_(p, name) {
  const key = 'issued_' + name;
  const hash = p.getProperty(key);
  if (hash) {
    p.deleteProperty('access_' + hash);
    p.deleteProperty(key);
  }
}

function digest_(s) {
  return Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s),
  );
}

function identify_(token, p, directory, props) {
  if (!token || typeof token !== 'string') return null;
  const adminIssued = !!(props ? props['issued_' + SYSTEM_ADMIN_NAME] : p.getProperty('issued_' + SYSTEM_ADMIN_NAME));
  if (!adminIssued && token === INITIAL_ADMIN_PASSWORD) {
    const adminMember = directory.members.find((m) => m.name === SYSTEM_ADMIN_NAME);
    if (!adminMember) return null;
    return {
      name: SYSTEM_ADMIN_NAME,
      admin: true,
      schedule: true,
      level: 'システム管理者',
      isSystemAdmin: true,
      usingInitialPassword: true,
    };
  }
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const key = 'access_' + digest_(token);
  const name = props ? props[key] : p.getProperty(key);
  if (!name) return null;
  const member = directory.members.find((m) => m.name === name);
  if (!member) return null;
  const level = member.level;
  const admin = level === 'システム管理者';
  const isSystemAdmin = member.name === SYSTEM_ADMIN_NAME || !member.part;
  return {
    name,
    admin,
    schedule: admin || level === '予定管理者',
    level,
    isSystemAdmin,
    usingInitialPassword: false,
  };
}

function saveMember(token, change) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, true);
    const { directory, config } = master;
    const actor = identify_(token, p, directory, null);
    if (!actor || !actor.admin) throw Error('管理者専用です');
    const { action, name, part, jobs, level, joined, revision } = change;
    if (revision !== directory.revision) throw Error('名簿が更新されました。再読み込みしてください');
    const members = directory.members;
    const member = members.find((m) => m.name === name);
    if (!['add', 'update', 'delete'].includes(action) || (action !== 'add' && !member)) {
      throw Error('団員を確認してください');
    }
    if (name === SYSTEM_ADMIN_NAME && (action === 'delete' || level !== 'システム管理者')) {
      throw Error('システム管理者の削除や権限変更はできません');
    }
    if (actor.name === name && (action === 'delete' || level !== actor.level)) {
      throw Error('自分の管理者権限の変更・削除はできません');
    }
    if (action === 'delete') {
      revokeCode_(p, name);
      members.splice(members.indexOf(member), 1);
    } else {
      if (!VALID_LEVELS.includes(level) || !Array.isArray(jobs)) {
        throw Error('権限・役職を確認してください');
      }
      const rawJoined = joined === undefined || joined === null ? '' : String(joined).trim();
      const cleanJoined = rawJoined ? normalizeDateString_(rawJoined) : '';
      if (rawJoined && !cleanJoined) throw Error('入団日の形式を確認してください');
      const allowedRoles = config.roles || [];
      const selected = name === SYSTEM_ADMIN_NAME ? [] : allowedRoles.filter((j) => jobs.includes(j));
      if (action === 'add') {
        if (
          typeof name !== 'string' || !name.trim() || name !== name.trim() ||
          name.length > 24 || name in Object.prototype || /[\x00-\x1f]/.test(name) ||
          typeof part !== 'string' || !part.trim() || part !== part.trim() || part.length > 16 || /[\x00-\x1f]/.test(part)
        ) {
          throw Error('氏名とパートを確認してください');
        }
        if (members.some((m) => m.name.replace(/\s/g, '') === name.replace(/\s/g, ''))) {
          throw Error('同じ氏名の団員が登録されています');
        }
        members.push({ name, part, jobs: selected, level, joined: cleanJoined });
      } else {
        if (name !== SYSTEM_ADMIN_NAME) {
          if (
            typeof part !== 'string' || !part.trim() || part !== part.trim() ||
            part.length > 16 || /[\x00-\x1f]/.test(part)
          ) {
            throw Error('パートを確認してください');
          }
          member.part = part;
          member.joined = cleanJoined;
        }
        member.jobs = selected;
        member.level = level;
      }
    }
    directory.revision++;
    config.directoryRevision = directory.revision;
    writeMembersSheet_(book, members);
    setConfigValue_(book, 'directoryRevision', String(directory.revision));
    appendLog_(
      book,
      action === 'add' ? '団員追加' : action === 'delete' ? '団員削除' : '団員更新',
      actor.name,
      action === 'delete' ? name : name + '（' + (part ? part + ' / ' : '') + level + '）',
    );
    SpreadsheetApp.flush();
    cacheMaster_(id, master);
    return memberView_(directory, true, null, p, config);
  } finally {
    lock.releaseLock();
  }
}

function accessCode(token, name, action) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const id = p.getProperty('book');
    let book = null;
    let master = action === 'check' && id ? cachedMaster_(id) : null;
    if (!master) {
      const ensured = ensureBook_(p);
      book = ensured.book;
      master = loadMasterFromBook_(book, true);
      cacheMaster_(ensured.id, master);
    }
    const a = identify_(token, p, master.directory, null);
    const member = master.directory.members.find((m) => m.name === name);
    if (!a || !a.admin || !member) throw Error('操作権限がありません');
    const k = 'issued_' + name;
    const old = p.getProperty(k);
    if (action === 'check') {
      return {
        issued: !!old,
        level: member.level,
        setup: buildSetupStatus_(null, p, master.directory, master.config),
      };
    }
    if (!['issue', 'revoke'].includes(action)) throw Error('操作が無効です');
    if (name === SYSTEM_ADMIN_NAME && action === 'revoke') {
      throw Error('システム管理者のログインコードは失効できません（再発行のみ可能です）');
    }
    revokeCode_(p, name);
    if (!book && id) book = SpreadsheetApp.openById(id);
    if (action === 'revoke') {
      appendLog_(book, 'コード失効', a.name, name);
      return {
        issued: false,
        level: member.level,
        setup: buildSetupStatus_(null, p, master.directory, master.config),
      };
    }
    const secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    const h = digest_(secret);
    p.setProperty(k, h);
    p.setProperty('access_' + h, name);
    appendLog_(book, 'コード発行', a.name, name);
    return {
      issued: true,
      level: member.level,
      id: secret,
      replacedSelf: name === a.name,
      setup: buildSetupStatus_(null, p, master.directory, master.config),
    };
  } finally {
    lock.releaseLock();
  }
}

function completeSetup(token) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, true);
    const actor = identify_(token, p, master.directory, null);
    if (!actor || !actor.admin) throw Error('管理者専用です');
    const setup = buildSetupStatus_(null, p, master.directory, master.config);
    if (!setup.adminCodeIssued) {
      throw Error('先にシステム管理者の新しいログインコードを発行してください');
    }
    if (setup.regularMemberCount < 1) {
      throw Error('先に団員を1名以上登録してください');
    }
    if (setup.issuedMemberCount < 1) {
      throw Error('登録した団員のログインコードを発行してください');
    }
    master.config.setupCompleted = true;
    setConfigValue_(book, 'setupCompleted', 'true');
    appendLog_(book, '初期セットアップ完了', actor.name, '団員' + setup.regularMemberCount + '名で開始');
    SpreadsheetApp.flush();
    cacheMaster_(id, master);
    const updatedSetup = buildSetupStatus_(null, p, master.directory, master.config);
    return { ok: true, setup: updatedSetup };
  } finally {
    lock.releaseLock();
  }
}

function saveHeaderConfig(token, payload) {
  if (!payload || typeof payload !== 'object') throw Error('入力内容を確認してください');
  const orgCode = String(payload.orgCode === undefined || payload.orgCode === null ? '' : payload.orgCode).trim();
  const orgName = String(payload.orgName === undefined || payload.orgName === null ? '' : payload.orgName).trim();
  const appTitle = String(payload.appTitle === undefined || payload.appTitle === null ? '' : payload.appTitle).trim();
  if (!orgName || orgName.length > 40 || /[\x00-\x1f]/.test(orgName)) {
    throw Error('団体名を確認してください（1〜40文字）');
  }
  if (orgCode.length > 24 || /[\x00-\x1f]/.test(orgCode)) {
    throw Error('団体略称を確認してください（24文字以内）');
  }
  if (appTitle.length > 40 || /[\x00-\x1f]/.test(appTitle)) {
    throw Error('アプリ種別名を確認してください（40文字以内）');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, true);
    const actor = identify_(token, p, master.directory, null);
    if (!actor || !actor.admin) throw Error('管理者専用です');
    setConfigValues_(book, { orgCode, orgName, appTitle });
    master.config.orgCode = orgCode;
    master.config.orgName = orgName;
    master.config.appTitle = appTitle;
    appendLog_(book, 'タイトル設定更新', actor.name, [orgCode, orgName, appTitle].filter(Boolean).join(' '));
    SpreadsheetApp.flush();
    cacheMaster_(id, master);
    return { orgCode, orgName, appTitle };
  } finally {
    lock.releaseLock();
  }
}

function saveMasterList(token, kind, items) {
  if (!['activities', 'venues', 'sections'].includes(kind)) throw Error('対象のマスターを確認してください');
  if (!Array.isArray(items) || items.length > 200) throw Error('登録件数を確認してください');
  const maxLen = kind === 'activities' ? 100 : kind === 'venues' ? 60 : 16;
  const cleaned = [];
  const seen = new Set();
  for (const raw of items) {
    if (typeof raw !== 'string') throw Error('入力内容を確認してください');
    const name = raw.trim();
    if (!name) continue;
    if (name.length > maxLen || /[\x00-\x1f]/.test(name)) {
      throw Error('項目名を確認してください（' + maxLen + '文字以内）');
    }
    if (!seen.has(name)) {
      seen.add(name);
      cleaned.push(name);
    }
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, true);
    const actor = identify_(token, p, master.directory, null);
    if (kind === 'sections') {
      if (!actor || !actor.admin) throw Error('管理者専用です');
    } else if (!actor || !actor.schedule) {
      throw Error('予定の変更権限がありません');
    }
    const sheetName =
      kind === 'activities' ? SHEETS.ACTIVITIES : kind === 'venues' ? SHEETS.VENUES : SHEETS.SECTIONS;
    const header =
      kind === 'activities' ? '活動内容' : kind === 'venues' ? '場所名' : 'セクション名';
    writeListSheet_(book, sheetName, header, cleaned);
    master[kind] = cleaned;
    appendLog_(book, sheetName + '更新', actor.name, cleaned.length + '件');
    SpreadsheetApp.flush();
    cacheMaster_(id, master);
    return { kind, items: cleaned };
  } finally {
    lock.releaseLock();
  }
}

function savePartMaster(token, payload) {
  if (!payload || !Array.isArray(payload.parts) || payload.parts.length > 100)
    throw Error('パート一覧を確認してください');
  const cleanedParts = [];
  const seenParts = new Set();
  for (const raw of payload.parts) {
    if (!raw || typeof raw !== 'object') throw Error('パートの入力内容を確認してください');
    const part = String(raw.part || '').trim();
    if (!part) continue;
    if (part.length > 16 || /[\x00-\x1f]/.test(part))
      throw Error('パート名を確認してください（16文字以内）');
    const section = String(raw.section || '').trim() || '他';
    if (section.length > 16 || /[\x00-\x1f]/.test(section))
      throw Error('セクション名を確認してください（16文字以内）');
    const iconKey = String(raw.iconKey || '').trim().toLowerCase();
    if (iconKey && !/^[a-z0-9_-]{1,32}$/.test(iconKey))
      throw Error('アイコンキーは半角英数字・ハイフン・アンダースコア（32文字以内）で指定してください');
    const partKey = part.toLowerCase();
    if (seenParts.has(partKey)) continue;
    seenParts.add(partKey);
    cleanedParts.push({ section, part, iconKey, order: cleanedParts.length + 1 });
  }
  const iconChanges = payload.iconChanges && typeof payload.iconChanges === 'object' ? payload.iconChanges : {};
  const upsertEntries = iconChanges.upsert && typeof iconChanges.upsert === 'object' ? Object.entries(iconChanges.upsert) : [];
  const removeKeys = Array.isArray(iconChanges.remove) ? iconChanges.remove : [];
  if (upsertEntries.length > 100 || removeKeys.length > 100)
    throw Error('アイコンの変更件数が多すぎます');
  const validatedUpserts = [];
  for (const [rawKey, rawData] of upsertEntries) {
    const key = String(rawKey || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,32}$/.test(key))
      throw Error('アイコンキーを確認してください: ' + rawKey);
    const dataUrl = String(rawData || '').trim();
    if (
      !/^data:image\/(webp|png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) ||
      dataUrl.length > 45000
    )
      throw Error('アイコン画像の形式またはサイズを確認してください: ' + key);
    validatedUpserts.push([key, dataUrl]);
  }
  const validatedRemovals = [];
  for (const rawKey of removeKeys) {
    const key = String(rawKey || '').trim().toLowerCase();
    if (!key) continue;
    if (!/^[a-z0-9_-]{1,32}$/.test(key)) throw Error('削除対象のアイコンキーを確認してください');
    validatedRemovals.push(key);
  }
  const renameMap = new Map();
  if (Array.isArray(payload.renames)) {
    for (const pair of payload.renames) {
      if (!pair || typeof pair !== 'object') continue;
      const from = String(pair.from || '').trim();
      const to = String(pair.to || '').trim();
      if (!from || !to || from.toLowerCase() === to.toLowerCase()) continue;
      if (to.length > 16 || /[\x00-\x1f]/.test(to)) continue;
      renameMap.set(from.toLowerCase(), to);
    }
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, p, true);
    const actor = identify_(token, p, master.directory, null);
    if (!actor || !actor.admin) throw Error('管理者専用です');
    let icons = readIconsSheet_(book);
    if (icons === null) icons = readBundledIcons_();
    let iconsChanged = false;
    for (const key of validatedRemovals) {
      if (Object.prototype.hasOwnProperty.call(icons, key)) {
        delete icons[key];
        iconsChanged = true;
      }
    }
    for (const [key, dataUrl] of validatedUpserts) {
      icons[key] = dataUrl;
      iconsChanged = true;
    }
    for (const item of cleanedParts) {
      if (item.iconKey && !Object.prototype.hasOwnProperty.call(icons, item.iconKey)) {
        item.iconKey = '';
      }
    }
    writePartsSheet_(book, cleanedParts);
    master.parts = cleanedParts;
    const { membersChanged, updatedDays } = applyPartRenames_(
      book,
      id,
      master.config,
      master.directory,
      renameMap,
    );
    for (const item of cleanedParts) {
      if (item.section && item.section !== '他') {
        appendUniqueMasterItem_(book, SHEETS.SECTIONS, 'セクション名', master.sections, item.section);
      }
    }
    if (iconsChanged) {
      writeIconsSheet_(book, icons);
      master.config.iconsRevision = (master.config.iconsRevision || 0) + 1;
      setConfigValue_(book, 'iconsRevision', String(master.config.iconsRevision));
      cacheIcons_(id, icons);
    }
    appendLog_(
      book,
      'パートマスター更新',
      actor.name,
      cleanedParts.length +
        '件' +
        (iconsChanged ? '（アイコン更新あり）' : '') +
        (membersChanged ? '（団員パート連動更新）' : ''),
    );
    SpreadsheetApp.flush();
    cacheMaster_(id, master);
    return {
      parts: cleanedParts,
      sections: master.sections,
      icons,
      iconsRevision: master.config.iconsRevision || 0,
      directory: membersChanged ? memberView_(master.directory, true, null, p, master.config) : null,
      updatedDays,
    };
  } finally {
    lock.releaseLock();
  }
}

function saveFormation(token, payload) {
  if (!payload || typeof payload !== 'object') throw Error('フォーメーション情報を確認してください');
  const name = String(payload.name || '').trim();
  const prevName = String(payload.prevName || '').trim();
  const memo = String(payload.memo || '').trim();
  if (!name || name.length > 40 || /[\x00-\x1f]/.test(name))
    throw Error('フォーメーション名は1〜40文字で入力してください');
  if (memo.length > 200) throw Error('メモは200文字以内で入力してください');
  const items = validateFormationItems_(payload.items || []);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, p, true);
    const actor = identify_(token, p, master.directory, null);
    if (!actor || !actor.schedule) throw Error('予定の変更権限がありません');
    const list = Array.isArray(master.formations) ? master.formations.slice() : [];
    const conflict = list.find((f) => f.name === name && f.name !== prevName);
    if (conflict) throw Error('同じ名前のフォーメーションがすでに登録されています');
    const updatedAt = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm');
    const record = { name, memo, items, updatedAt };
    const idx = prevName ? list.findIndex((f) => f.name === prevName) : list.findIndex((f) => f.name === name);
    if (idx >= 0) list[idx] = record;
    else list.push(record);
    writeFormationsSheet_(book, list);
    master.formations = list;
    const updatedDays = prevName && prevName !== name ? applyFormationRename_(book, id, prevName, name) : {};
    appendLog_(book, 'フォーメーション保存', actor.name, name + '（配置' + items.length + '件）');
    SpreadsheetApp.flush();
    cacheMaster_(id, master);
    return { formations: list, savedName: name, updatedDays };
  } finally {
    lock.releaseLock();
  }
}

function deleteFormation(token, name) {
  const target = String(name || '').trim();
  if (!target) throw Error('削除するフォーメーションを指定してください');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, p, true);
    const actor = identify_(token, p, master.directory, null);
    if (!actor || !actor.schedule) throw Error('予定の変更権限がありません');
    const list = (master.formations || []).filter((f) => f.name !== target);
    writeFormationsSheet_(book, list);
    master.formations = list;
    appendLog_(book, 'フォーメーション削除', actor.name, target);
    SpreadsheetApp.flush();
    cacheMaster_(id, master);
    return { formations: list };
  } finally {
    lock.releaseLock();
  }
}

// 当日配置は1予定に複数（第1部・第2部…）登録できる。
// 保存形式: formationLayout = { layouts: [ { id, name, memo, items, updatedAt }, ... ] }
// 旧形式（{ memo, items, updatedAt } の単一配置）は読み込み時に1件の一覧として扱う。
const MAX_EVENT_LAYOUTS = 20;
const MAX_DAY_JSON_CHARS = 45000; // スプレッドシートの1セル上限（50,000文字）に余裕を持たせる

function legacyEventLayoutName_(ev) {
  return String((ev && ev.formation) || '').trim() || '当日配置';
}

function readEventLayouts_(ev) {
  const raw = ev && ev.formationLayout;
  if (!raw || typeof raw !== 'object') return [];
  const fallback = legacyEventLayoutName_(ev);
  if (Array.isArray(raw.layouts)) {
    const used = new Set();
    return raw.layouts
      .filter((l) => l && typeof l === 'object' && Array.isArray(l.items))
      .map((l, i) => {
        let id = String(l.id || '').trim().slice(0, 40);
        if (!id || used.has(id)) id = 'L' + (i + 1);
        while (used.has(id)) id += '_';
        used.add(id);
        return {
          id,
          name: String(l.name || '').trim() || '第' + (i + 1) + '部',
          memo: String(l.memo || ''),
          items: l.items,
          updatedAt: String(l.updatedAt || ''),
        };
      });
  }
  if (Array.isArray(raw.items)) {
    return [
      {
        id: 'legacy',
        name: String(raw.name || '').trim() || fallback,
        memo: String(raw.memo || ''),
        items: raw.items,
        updatedAt: String(raw.updatedAt || ''),
      },
    ];
  }
  return [];
}

function writeEventLayouts_(ev, layouts) {
  if (!layouts.length) {
    delete ev.formationLayout;
    return;
  }
  ev.formationLayout = {
    layouts: layouts.map((l) => ({
      id: l.id,
      name: l.name,
      memo: l.memo || '',
      items: l.items || [],
      updatedAt: l.updatedAt || '',
    })),
  };
}

function newEventLayoutId_(layouts) {
  const used = new Set(layouts.map((l) => l.id));
  let id;
  do {
    id = 'L' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
  } while (used.has(id));
  return id;
}

function saveEventFormation(token, payload) {
  if (!payload || typeof payload !== 'object') throw Error('当日配置の情報を確認してください');
  const date = String(payload.date || '').trim();
  const idx = Number(payload.idx);
  const signature = String(payload.signature || '');
  const reset = !!payload.reset;
  const remove = !!payload.delete;
  const isNew = !!payload.isNew;
  const layoutId = String(payload.layoutId || '').trim();
  const formation = String(payload.formation || '').trim();
  const hasName = payload.name !== undefined && payload.name !== null;
  const layoutName = hasName ? String(payload.name || '').trim() : '';
  const memo = String(payload.memo || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(idx) || idx < 0)
    throw Error('対象の予定を確認してください');
  if (formation.length > 40 || /[\x00-\x1f]/.test(formation))
    throw Error('フォーメーション名を確認してください');
  if (layoutName.length > 40 || /[\x00-\x1f]/.test(layoutName))
    throw Error('当日配置の名前は40文字以内で入力してください');
  if (memo.length > 200) throw Error('メモは200文字以内で入力してください');
  const items = reset || remove ? [] : validateFormationItems_(payload.items || []);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, p, true);
    const actor = identify_(token, p, master.directory, null);
    if (!actor || !actor.schedule) throw Error('予定の変更権限がありません');
    const sheet = sheet_(book, SHEETS.SCHEDULE);
    if (!sheet || sheet.getLastRow() < 1) throw Error('予定が見つかりません');
    const values = sheet.getDataRange().getValues();
    let rowNum = -1;
    let list = null;
    for (let i = 0; i < values.length; i++) {
      const raw = values[i][0];
      if (!raw) continue;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        continue;
      }
      if (parsed[0] === date) {
        rowNum = i + 1;
        list = parsed[1];
        break;
      }
    }
    const e = Array.isArray(list) ? list[idx] : null;
    if (rowNum < 0 || !e || (signature && JSON.stringify([e.title, e.time, e.place]) !== signature))
      throw Error('予定が変更されました。再読み込みしてください');
    // ひな型（予定のフォーメーション名）の変更は、名前が指定されたときだけ行う。
    if (formation) e.formation = formation;
    const layouts = readEventLayouts_(e);
    const now = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm');
    let savedLayoutId = '';
    let logType = '当日配置保存';
    let logExtra = '';
    if (reset) {
      layouts.length = 0;
      logType = '当日配置リセット';
    } else if (remove) {
      const at = layoutId ? layouts.findIndex((l) => l.id === layoutId) : layouts.length ? 0 : -1;
      if (at < 0) throw Error('削除する当日配置が見つかりません。再読み込みしてください');
      logExtra = '（' + layouts[at].name + '）';
      layouts.splice(at, 1);
      logType = '当日配置削除';
    } else {
      let target = null;
      if (isNew) {
        if (layouts.length >= MAX_EVENT_LAYOUTS)
          throw Error('1つの予定に登録できる当日配置は' + MAX_EVENT_LAYOUTS + '件までです');
      } else if (layoutId) {
        target = layouts.find((l) => l.id === layoutId) || null;
        if (!target) throw Error('対象の当日配置が見つかりません。再読み込みしてください');
      } else if (layouts.length) {
        // 旧クライアント（layoutId なし）は先頭の配置を更新する。
        target = layouts[0];
      }
      if (!target) {
        target = { id: newEventLayoutId_(layouts), name: '', memo: '', items: [], updatedAt: '' };
        layouts.push(target);
      }
      const pos = layouts.indexOf(target);
      target.name = layoutName || target.name || '第' + (pos + 1) + '部';
      target.memo = memo;
      target.items = items;
      target.updatedAt = now;
      savedLayoutId = target.id;
      logExtra = '（' + target.name + '・配置' + items.length + '件）';
    }
    writeEventLayouts_(e, layouts);
    const json = JSON.stringify([date, list]);
    if (json.length > MAX_DAY_JSON_CHARS)
      throw Error('この日の予定データが大きくなりすぎるため保存できません。当日配置の数や配置アイテムを減らしてください');
    sheet.getRange(rowNum, 1).setValue(json);
    try {
      dropDaysCache_(id);
    } catch (err) {}
    appendLog_(book, logType, actor.name, date + ' ' + e.title + logExtra);
    SpreadsheetApp.flush();
    return { date, idx, list, savedLayoutId, layouts: readEventLayouts_(e) };
  } finally {
    lock.releaseLock();
  }
}

function reloadMaster(token) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const props = p.getProperties();
    const { id, book } = ensureBook_(p);
    const master = loadMasterFromBook_(book, true);
    const a = identify_(token, p, master.directory, null);
    if (!a || !a.schedule) throw Error('操作権限がありません');
    cacheMaster_(id, master);
    const icons = readIconsSheet_(book);
    if (icons !== null) cacheIcons_(id, icons);
    const sheet = sheet_(book, SHEETS.SCHEDULE) || book.insertSheet(SHEETS.SCHEDULE);
    const values = sheet.getLastRow() > 0 ? sheet.getDataRange().getValues() : [];
    const x = {};
    const dayRows = {};
    values.forEach(([value], i) => {
      if (!value) return;
      const [day, list] = JSON.parse(value);
      x[day] = list;
      dayRows[day] = i + 1;
    });
    for (const d of Object.keys(x)) if (!x[d].length) delete x[d];
    cacheDays_(id, { x, dayRows });
    return initialView_(props, p, master, a, { x, dayRows });
  } finally {
    lock.releaseLock();
  }
}

function recordLogin(token) {
  const p = PropertiesService.getScriptProperties();
  const props = p.getProperties();
  const id = props.book;
  if (!id) return false;
  const master = getMaster_(p, id, false);
  if (!master) return false;
  const a = identify_(token, p, master.directory, props);
  if (!a) return false;
  appendLogById_(
    id,
    'ログイン成功',
    a.name,
    a.usingInitialPassword ? '初期パスワードログイン' : '個人コードログイン',
  );
  return true;
}

function validateGuests_(guests) {
  if (!Array.isArray(guests)) throw Error('ゲストの入力を確認してください');
  return guests.map((guest) => {
    const { type, part, name = '', gender = '' } = guest || {};
    if (
      !['見学', 'EXT'].includes(type) || typeof part !== 'string' || !part.trim() ||
      part.length > 16 || typeof name !== 'string' || name.length > 40 ||
      !['', '男性', '女性', 'その他'].includes(gender)
    ) {
      throw Error('ゲストの区分・楽器・名前・性別を確認してください');
    }
    return { type, part: part.trim(), name: name.trim(), gender };
  });
}

function scheduleView_(result) {
  if (!result.a.schedule) {
    for (const list of Object.values(result.x)) {
      for (const event of list) {
        for (const guest of event.guests || []) delete guest.gender;
      }
    }
  }
  return result;
}

function isPlayableMember_(directory, name) {
  return directory.members.some((m) => m.name === name && m.name !== SYSTEM_ADMIN_NAME && !!m.part);
}

function updateAnswer_(q, actor, directory, list) {
  if (!actor.admin && q.who !== actor.name) throw Error('本人の出欠のみ変更できます');
  if (!isPlayableMember_(directory, q.who)) throw Error('団員名を確認してください');
  if (
    typeof q.memo !== 'string' || q.memo.length > 100 ||
    !['○ 参加', '× 不参加', '△ 未定', '未回答'].includes(q.status)
  ) {
    throw Error('回答内容を確認してください');
  }
  const e = list[q.idx];
  if (!Number.isInteger(q.idx) || !e || JSON.stringify([e.title, e.time, e.place]) !== q.signature) {
    throw Error('予定が変更されました。再読み込みしてください');
  }
  const key = q.who.replace(/\s/g, '');
  e.rows = e.rows.filter((r) => r.who.replace(/\s/g, '') !== key);
  if (q.status !== '未回答') e.rows.push({ who: q.who, status: q.status, memo: q.memo });
  return e.rows;
}

function attendAll_(q, actor, directory, sheet, x, dayRows) {
  if ((!actor.admin && actor.name !== q.who) || !isPlayableMember_(directory, q.who)) {
    throw Error('対象の団員を確認してください');
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month) || !Array.isArray(q.targets) || !q.targets.length) {
    throw Error('対象の月と予定を確認してください');
  }
  const changed = new Set();
  const key = q.who.replace(/\s/g, '');
  let added = 0;
  const updates = q.targets.map(({ date, idx, signature }) => {
    const event = x[date]?.[idx];
    if (
      typeof date !== 'string' || !date.startsWith(q.month + '-') ||
      !Number.isInteger(idx) || !event ||
      JSON.stringify([event.title, event.time, event.place]) !== signature
    ) {
      throw Error('予定が変更されました。再読み込みしてください');
    }
    if (!event.rows.some((r) => r.who.replace(/\s/g, '') === key)) {
      event.rows.push({ who: q.who, status: '○ 参加', memo: '' });
      changed.add(date);
      added++;
    }
    return { date, idx, rows: event.rows };
  });
  const days = [...changed].sort((a, b) => dayRows[a] - dayRows[b]);
  for (let i = 0; i < days.length;) {
    const start = dayRows[days[i]];
    const values = [];
    while (i < days.length && dayRows[days[i]] === start + values.length) {
      const day = days[i++];
      values.push([JSON.stringify([day, x[day]])]);
    }
    sheet.getRange(start, 1, values.length, 1).setValues(values);
  }
  if (added) SpreadsheetApp.flush();
  return { updates, added };
}

function cachedDays_(id) {
  try {
    const key = 'days:' + id;
    const json = cacheGetLarge_(CacheService.getScriptCache(), [key])[key];
    return json ? JSON.parse(json) : null;
  } catch (err) {
    return null;
  }
}

function cacheDays_(id, days) {
  try {
    cachePutLarge_(CacheService.getScriptCache(), 'days:' + id, JSON.stringify(days));
  } catch (err) {
    console.warn('予定キャッシュを省略', err.message);
  }
}

// 予定シートを書き換えた（または書き換える）ときにロック内で呼ぶ。
// 世代番号を進めて、ロックなしで読んだ古いデータがキャッシュに戻されるのを防ぐ。
function dropDaysCache_(id) {
  const cache = CacheService.getScriptCache();
  cache.remove('days:' + id);
  cache.put(DAYS_GEN_PREFIX + id, Utilities.getUuid(), CACHE_TTL);
}

// 予定キャッシュがないときの閲覧用。ロックを待たずに予定シートを読む。
function readDaysUnlocked_(id) {
  const cache = CacheService.getScriptCache();
  const genKey = DAYS_GEN_PREFIX + id;
  const gen = cache.get(genKey);
  const sheet = sheet_(SpreadsheetApp.openById(id), SHEETS.SCHEDULE);
  if (!sheet) return null;
  const values = sheet.getLastRow() > 0 ? sheet.getDataRange().getValues() : [];
  const x = {};
  const dayRows = {};
  values.forEach(([value], i) => {
    if (!value) return;
    const [day, list] = JSON.parse(value);
    x[day] = list;
    dayRows[day] = i + 1;
  });
  for (const d of Object.keys(x)) if (!x[d].length) delete x[d];
  const days = { x, dayRows };
  // 読み込み中に書き込みがあった場合はキャッシュしない（ロック中の書き込みとは競合させない）。
  const lock = LockService.getScriptLock();
  if (lock.tryLock(0)) {
    try {
      if (cache.get(genKey) === gen) cacheDays_(id, days);
    } finally {
      lock.releaseLock();
    }
  }
  return days;
}

function initialView_(props, p, master, a, days) {
  const { config, directory, sections, parts, activities, venues, formations } = master;
  const calendar = JSON.parse((props && props.jpHolidayCache) || 'null');
  const setup = buildSetupStatus_(props, p, directory, config);
  const preferred = a.isSystemAdmin ? '' : a.name;
  return scheduleView_({
    ...days,
    a,
    calendar,
    config,
    sections,
    parts,
    activities,
    venues,
    formations: formations || [],
    setup,
    ...memberView_(directory, a.admin, props, p, config),
    preferred: isPlayableMember_(directory, preferred) ? preferred : '',
  });
}

function refreshHolidays(token) {
  const p = PropertiesService.getScriptProperties();
  const props = p.getProperties();
  if (!props.book) return null;
  const master = getMaster_(p, props.book, false);
  if (!master || !identify_(token, p, master.directory, props)) return null;
  return readNationalHolidays_(p);
}

function sync(q) {
  const reading = !q.date && !q.targets;
  if (!q || !q.token) return { login: true };
  const p = PropertiesService.getScriptProperties();
  const props = p.getProperties();
  const answering = q.date && !q.title && !q.edit && !q.remove && q.who;
  let id = props.book || null;

  if (id) {
    let cachedMaster = null;
    let cachedDays = null;
    try {
      const keys = reading ? ['master:' + id, 'days:' + id] : ['master:' + id];
      const hit = cacheGetLarge_(CacheService.getScriptCache(), keys);
      if (hit['master:' + id]) cachedMaster = validMaster_(JSON.parse(hit['master:' + id]));
      if (hit['days:' + id]) cachedDays = JSON.parse(hit['days:' + id]);
    } catch (e) {}
    if (cachedMaster) {
      const a = identify_(q.token, p, cachedMaster.directory, props);
      if (!a) {
        appendLogById_(id, 'ログイン失敗', '不明', '無効なログインコード');
        return { login: true };
      }
      if (reading && cachedDays) return initialView_(props, p, cachedMaster, a, cachedDays);
      if (reading) {
        const days = readDaysUnlocked_(id);
        if (days) return initialView_(props, p, cachedMaster, a, days);
      }
    }
  }

  const opened = (reading || answering || q.targets) && id ? SpreadsheetApp.openById(id) : null;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (!id) id = p.getProperty('book');
    const adminIssued = !!p.getProperty('issued_' + SYSTEM_ADMIN_NAME);
    if (!id && (adminIssued || q.token !== INITIAL_ADMIN_PASSWORD)) {
      return { login: true };
    }
    let master = id ? cachedMaster_(id) : null;
    let book = opened;
    if (!id || !master) {
      const ensured = ensureBook_(p, opened);
      id = ensured.id;
      book = ensured.book;
      if (!master) {
        master = loadMasterFromBook_(book, true);
        cacheMaster_(id, master);
      }
    } else if (!book) {
      book = SpreadsheetApp.openById(id);
    }
    const { directory } = master;
    const latestProps = p.getProperties();
    const a = identify_(q.token, p, directory, latestProps);
    if (!a) {
      appendLog_(book, 'ログイン失敗', '不明', '無効なログインコード');
      return { login: true };
    }
    if ((q.title || q.edit || q.remove) && !a.schedule) throw Error('予定の変更権限がありません');
    if (reading) {
      const days = cachedDays_(id);
      if (days) return initialView_(latestProps, p, master, a, days);
    }

    let prevCached = null;
    if (q.date || q.targets) {
      if (answering && !q.targets) prevCached = cachedDays_(id);
      try {
        dropDaysCache_(id);
      } catch (err) {
        console.warn('予定キャッシュの削除に失敗', err.message);
      }
    }
    let sheet = sheet_(book, SHEETS.SCHEDULE);
    if (!sheet) sheet = book.insertSheet(SHEETS.SCHEDULE);

    if (
      !q.targets && answering && q.revision === directory.revision &&
      Number.isSafeInteger(q.row) && q.row > 0 && /^\d{4}-\d{2}-\d{2}$/.test(q.date)
    ) {
      const cell = sheet.getRange(q.row, 1);
      const value = cell.getValue();
      if (value) {
        const [day, list] = JSON.parse(value);
        if (day === q.date) {
          const rows = updateAnswer_(q, a, directory, list);
          cell.setValue(JSON.stringify([day, list]));
          appendLog_(book, '出欠登録', a.name, q.date + ' ' + q.who + ' ' + q.status);
          SpreadsheetApp.flush();
          if (prevCached && prevCached.x && prevCached.dayRows && prevCached.dayRows[day] === q.row) {
            prevCached.x[day] = list;
            cacheDays_(id, prevCached);
          }
          return { rows };
        }
      }
    }

    const values = sheet.getLastRow() > 0 ? sheet.getDataRange().getValues() : [];
    const x = {};
    const dayRows = {};
    values.forEach(([value], i) => {
      if (!value) return;
      const [day, list] = JSON.parse(value);
      x[day] = list;
      dayRows[day] = i + 1;
    });

    if (q.targets) {
      const result = attendAll_(q, a, directory, sheet, x, dayRows);
      if (result.added) appendLog_(book, '一括参加', a.name, q.month + ' ' + q.who + ' ' + result.added + '件');
      for (const d of Object.keys(x)) if (!x[d].length) delete x[d];
      cacheDays_(id, { x, dayRows });
      return result;
    }

    if (!q.date) {
      for (const d of Object.keys(x)) if (!x[d].length) delete x[d];
      cacheDays_(id, { x, dayRows });
      return initialView_(latestProps, p, master, a, { x, dayRows });
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date)) throw Error('日付を確認してください');
    if (!x[q.date]) x[q.date] = [];
    const list = x[q.date];
    const e = list[q.idx];
    if (q.edit || q.remove) {
      if (
        !Number.isInteger(q.idx) ||
        !e ||
        JSON.stringify([e.title, e.time, e.place]) !== q.signature ||
        (e.guestRevision || 0) !== (q.guestRevision || 0)
      ) {
        throw Error('予定が変更されました。再読み込みしてください');
      }
    }

    let logType = '';
    let logDetail = '';
    if (q.remove) {
      logType = '予定削除';
      logDetail = q.date + ' ' + e.title;
      list.splice(q.idx, 1);
    } else if (q.title) {
      if (q.title.length > 100 || q.time.length > 40 || q.place.length > 60) {
        throw Error('予定を確認してください');
      }
      if (
        list.some(
          (item, i) =>
            (!q.edit || i !== q.idx) &&
            item.title === q.title &&
            item.time === q.time &&
            item.place === q.place,
        )
      ) {
        throw Error('この予定は登録済みです');
      }
      const guests = validateGuests_(q.guests === undefined ? (q.edit && e.guests) || [] : q.guests);
      const formation = String(
        q.formation === undefined ? (q.edit && e.formation) || '' : q.formation || '',
      ).trim();
      if (formation.length > 40 || /[\x00-\x1f]/.test(formation)) {
        throw Error('フォーメーション名を確認してください');
      }
      const item = {
        title: q.title,
        time: q.time,
        place: q.place,
        formation,
        rows: q.edit ? e.rows : [],
        guests,
        guestRevision: (q.edit ? e.guestRevision || 0 : 0) + 1,
      };
      // フォーメーションを変えない限り、当日配置はそのまま残す。
      if (q.edit && e.formationLayout && (e.formation || '') === formation) {
        item.formationLayout = e.formationLayout;
      }
      if (q.edit) {
        list[q.idx] = item;
        logType = '予定変更';
      } else {
        list.push(item);
        logType = '予定登録';
      }
      logDetail = q.date + ' ' + q.title;
    } else {
      updateAnswer_(q, a, directory, list);
      logType = '出欠登録';
      logDetail = q.date + ' ' + q.who + ' ' + q.status;
    }

    if (!dayRows[q.date]) dayRows[q.date] = values.length + 1;
    sheet.getRange(dayRows[q.date], 1).setValue(JSON.stringify([q.date, x[q.date]]));
    let masterUpdated = false;
    if (q.title && !q.remove) {
      if (appendUniqueMasterItem_(book, SHEETS.ACTIVITIES, '活動内容', master.activities, q.title)) {
        masterUpdated = true;
      }
      if (appendUniqueMasterItem_(book, SHEETS.VENUES, '場所名', master.venues, q.place)) {
        masterUpdated = true;
      }
    }
    appendLog_(book, logType, a.name, logDetail);
    SpreadsheetApp.flush();
    if (masterUpdated) cacheMaster_(id, master);
    for (const d of Object.keys(x)) if (!x[d].length) delete x[d];
    cacheDays_(id, { x, dayRows });
    return initialView_(latestProps, p, master, a, { x, dayRows });
  } finally {
    lock.releaseLock();
  }
}

function readNationalHolidays_(p) {
  const now = Date.now();
  const today = Utilities.formatDate(new Date(now), 'Asia/Tokyo', 'yyyy-MM-dd');
  const minYear = Number(today.slice(0, 4));
  const old = JSON.parse(p.getProperty('jpHolidayCache') || '{"days":{},"updated":""}');
  if (old.updated === today || Number(p.getProperty('jpHolidayRetry')) > now) return old;
  try {
    const res = UrlFetchApp.fetch('https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv', {
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw Error('HTTP ' + res.getResponseCode());
    let csv = res.getContentText('UTF-8');
    if (!csv.includes('元日')) csv = res.getContentText('Shift_JIS');
    const rows = Utilities.parseCsv(csv);
    const days = {};
    const counts = {};
    for (const row of rows.slice(1)) {
      if (!row.join('').trim()) continue;
      const match = String(row[0])
        .trim()
        .match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
      if (!match) throw Error('日付形式');
      const y = +match[1];
      const m = +match[2];
      const d = +match[3];
      if (y < minYear) continue;
      const key = [y, String(m).padStart(2, '0'), String(d).padStart(2, '0')].join('-');
      const label = String(row[1] || '').trim();
      if (
        !label ||
        label.includes('\uFFFD') ||
        label.length > 48 ||
        days[key] ||
        new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) !== key
      ) {
        throw Error('祝日データ不正');
      }
      days[key] = label;
      counts[y] = (counts[y] || 0) + 1;
    }
    if (
      !counts[minYear] ||
      Object.keys(counts).some((y) => counts[y] < 15 || days[y + '-01-01'] !== '元日') ||
      Object.keys(old.days).some((k) => Number(k.slice(0, 4)) >= minYear && !counts[k.slice(0, 4)])
    ) {
      throw Error('収録年の不足');
    }
    for (const key of Object.keys(days)) {
      if (days[key] !== '休日') continue;
      const dt = new Date(key + 'T00:00:00Z');
      let label = '国民の休日';
      for (let i = 1; i <= 7; i++) {
        dt.setUTCDate(dt.getUTCDate() - 1);
        const n = days[dt.toISOString().slice(0, 10)];
        if (!n || ['休日', '振替休日', '国民の休日'].includes(n)) break;
        if (dt.getUTCDay() === 0) {
          label = '振替休日';
          break;
        }
      }
      days[key] = label;
    }
    const record = { days, updated: today };
    p.setProperty('jpHolidayCache', JSON.stringify(record));
    p.deleteProperty('jpHolidayRetry');
    return record;
  } catch (err) {
    console.warn('祝日更新を保留: ' + err.message);
    p.setProperty('jpHolidayRetry', String(now + 3600000));
    return old;
  }
}

function checkCalendar() {
  const out = readNationalHolidays_(PropertiesService.getScriptProperties());
  console.log(JSON.stringify([out.updated, Object.keys(out.days).length]));
}
