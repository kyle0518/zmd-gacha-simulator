'use strict';

/* ===== Constants ===== */
const COST_PER_DRAW = 500;
const BASE_SIX_RATE = 0.8;
const FIVE_RATE = 8.0;
const SOFT_PITY_START = 65;
const SOFT_PITY_STEP = 5;
const HARD_PITY_SIX = 80;
const PITY_FIVE = 10;
const FEATURED_GUARANTEE = 120;
const TOKEN_CYCLE = 240;
const TOKEN_POTENTIAL_CAP = 6;
const HISTORY_LIMIT = 80;
const STORAGE_KEY = 'zmd-gacha-simulator:v2';

const DEFAULT_CONFIG = {
    commonUnits: {
        6: ['艾爾黛拉', '駿衛', '別禮', '餘燼', '黎風'],
        5: ['佩麗卡', '弧光', '艾維文娜', '大潘', '陳千語', '狼衛', '賽希', '晝雪', '阿列什'],
        4: ['秋栗', '卡契爾', '埃特拉', '螢石', '安塔爾']
    },
    pools: [{
        key: 'standard', tabLabel: '常駐', title: '基礎尋訪', subtitle: '永久開放',
        subtitleColor: '#fbff00', featured6: null, infoHtml: '<br><br>',
        panelGradient: 'linear-gradient(to right, rgba(254, 221, 0, 0.22) 0%, rgba(254, 221, 0, 0.62) 100%)'
    }]
};

/* ===== State ===== */
let COMMON_UNITS = {};
let POOL_CONFIG = {};
let GLOBAL_UNIT_IMAGES = {};
let GLOBAL_UNIT_IMAGE_FOCUS = {};
let currentPool = '';
let poolPityState = {};
let sharedPity = newSharedPity();
let bulletin = null;
let originalArt = false;
let totalCost = 0;
let totalDraws = 0;
let sixStarCounts = {};
let historyRecords = [];
let pending = null;
let switchTimer = null;
let drawTrigger = null;
let canPersist = false;

const $ = (id) => document.getElementById(id);
const els = {};

/* ===== Config ===== */
function buildUnits(extraUnits = {}) {
    return {
        6: [...(COMMON_UNITS[6] || []), ...(extraUnits[6] || [])],
        5: [...(COMMON_UNITS[5] || []), ...(extraUnits[5] || [])],
        4: [...(COMMON_UNITS[4] || []), ...(extraUnits[4] || [])]
    };
}

const TYPES = { chartered: '特許尋訪', refactor: '重構尋訪', standard: '基礎尋訪' };
const NOTICE = 'https://endfield.gryphline.com/zh-tw/news/';
const MAX_AGE = 36 * 60 * 60 * 1000;

function newSharedPity() {
    return { chartered: { five: 0, six: 0 }, refactor: { five: 0, six: 0 } };
}

function visiblePity(pool, saved, groups) {
    const group = groups[pool.kind];
    return group ? { ...saved, drawsWithoutFive: group.five, drawsWithoutSix: group.six } : saved;
}

function parseBulletin(raw) {
    if (!raw || raw.schema !== 1 || !/^[0-9]{4,10}$/.test(raw.source)
        || typeof raw.checkedAt !== 'string' || !Number.isFinite(Date.parse(raw.checkedAt))
        || !Array.isArray(raw.events) || !raw.events.length || raw.events.length > 256) return null;
    const keys = new Set();
    for (const e of raw.events) {
        if (!e || !/^tw-[0-9a-f]{16}$/.test(e.key) || keys.has(e.key)
            || !['chartered', 'refactor'].includes(e.kind) || !/^[0-9]{4,10}$/.test(e.source)
            || ![e.title, e.version, e.featured6].every(s => typeof s === 'string' && s.length && s.length <= 48)
            || typeof e.estimatedStart !== 'boolean' || !Number.isInteger(e.edition) || e.edition < 0 || e.edition > 99
            || !Array.isArray(e.six) || e.six.length < 6 || e.six.length > 12
            || new Set(e.six).size !== e.six.length || !e.six.includes(e.featured6)
            || !e.six.every(s => typeof s === 'string' && /^[\u3400-\u9fffA-Za-z0-9·・]{1,20}$/.test(s)
                && !Object.hasOwn(Object.prototype, s))
            || typeof e.startsAt !== 'string' || !Number.isFinite(Date.parse(e.startsAt)) || !String(e.startsAt).endsWith('+08:00')
            || (e.endsAt !== null && (!(Date.parse(e.endsAt) > Date.parse(e.startsAt))
                || !String(e.endsAt).endsWith('+08:00')))) return null;
        keys.add(e.key);
    }
    return raw.events.some(event => event.source === raw.source) ? raw : null;
}

function bannerStatus(pool, snapshot, now = Date.now()) {
    const e = pool.event;
    if (pool.kind === 'standard') return '常駐';
    if (!snapshot || !e) return '歷史';
    if (e.endsAt && now >= Date.parse(e.endsAt) + 60000) return '已結束';
    if (e.source !== snapshot.source) return '過往公告';
    const age = now - Date.parse(snapshot.checkedAt);
    if (age > MAX_AGE || age < -600000) return '待核對';
    if (now < Date.parse(e.startsAt)) return '預告';
    return e.endsAt ? '公告檔期' : '至維護前';
}

function dateTW(date) {
    return new Intl.DateTimeFormat('zh-TW', {
        timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(new Date(date));
}

function normalizeConfig(raw, now = Date.now()) {
    const config = raw || DEFAULT_CONFIG;
    COMMON_UNITS = config.commonUnits || DEFAULT_CONFIG.commonUnits;
    GLOBAL_UNIT_IMAGES = config.unitImages || {};
    GLOBAL_UNIT_IMAGE_FOCUS = config.unitImageFocus || {};
    bulletin = parseBulletin(config.official);
    const reported = (bulletin?.events || []).map(event => ({
        key: event.key, title: event.title, tabLabel: event.title, kind: event.kind,
        subtitle: event.featured6 + ' 獲得機率提升', event,
        subtitleColor: event.kind === 'chartered' ? '#ffc434' : '#92dfd3',
        featured6: event.featured6, units: { ...buildUnits(), 6: event.six }
    }));
    const rank = pool => {
        const status = bannerStatus(pool, bulletin, now);
        const upcoming = status === '預告' ? 4 : 0;
        return (pool.event.source === bulletin.source ? 0 : 8) + upcoming
            + (status === '已結束' ? 6 : 0) + (pool.kind === 'refactor' ? 1 : 0);
    };
    reported.sort((a, b) => rank(a) - rank(b));
    POOL_CONFIG = Object.fromEntries(reported.map(pool => [pool.key, pool]));
    for (const pool of config.pools || []) {
        if (!pool.key || Object.hasOwn(POOL_CONFIG, pool.key)) continue;
        POOL_CONFIG[pool.key] = {
            key: pool.key, kind: pool.key === 'standard' ? 'standard' : 'chartered',
            tabLabel: pool.tabLabel || pool.title, title: pool.title || pool.tabLabel,
            subtitle: pool.subtitle || '', subtitleColor: pool.subtitleColor || '#f4c542',
            featured6: pool.featured6 || null, units: pool.units || buildUnits(pool.extraUnits || {})
        };
    }
}

function getImageCandidates(unitName, poolKey) {
    const pool = POOL_CONFIG[poolKey] || {};
    const explicit = (pool.unitImages && pool.unitImages[unitName]) || GLOBAL_UNIT_IMAGES[unitName];
    // Original third-party portraits are opt-in, never sourced from announcements.
    if (!originalArt) return [];
    if (explicit) return [explicit];
    return [`images/${unitName}.png`, `images/${unitName}.webp`, `images/${unitName}.jpg`, `images/${unitName}.jpeg`];
}

function getImageFocus(unitName, poolKey) {
    const pool = POOL_CONFIG[poolKey] || {};
    return (pool.unitImageFocus && pool.unitImageFocus[unitName]) || GLOBAL_UNIT_IMAGE_FOCUS[unitName] || '50% 22%';
}

/* ===== Persistence ===== */
function saveState() {
    if (!canPersist) return;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            currentPool, poolPityState, sharedPity, originalArt, bulletinSource: bulletin?.source,
            sharedSixPityNonStandard: sharedPity.chartered.six,
            totalCost, totalDraws, sixStarCounts, historyRecords,
            skipLever: Boolean(els.skipLeverToggle && els.skipLeverToggle.checked)
        }));
    } catch {
        $('storageWarning').hidden = false;
    }
}

function counter(value, limit = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value >= 0 && value <= limit ? value : 0;
}

function restorePity(saved, pool) {
    const p = freshPityState(pool);
    if (!saved || typeof saved !== 'object') return p;
    p.drawsWithoutFive = counter(saved.drawsWithoutFive, PITY_FIVE - 1);
    p.drawsWithoutSix = counter(saved.drawsWithoutSix, HARD_PITY_SIX - 1);
    p.drawsWithoutFeatured6 = counter(saved.drawsWithoutFeatured6, FEATURED_GUARANTEE - 1);
    p.featured6CounterActive = Boolean(pool.featured6) && saved.featured6CounterActive !== false;
    p.drawsSinceTokenCounterStart = counter(saved.drawsSinceTokenCounterStart, TOKEN_CYCLE - 1);
    p.tokensObtained = counter(saved.tokensObtained);
    return p;
}

function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const s = JSON.parse(raw);
        if (!s || typeof s !== 'object') return;
        // Move to a newly published season once, without resetting any saved counters.
        if (Object.hasOwn(POOL_CONFIG, s.currentPool) && (!bulletin || s.bulletinSource === bulletin.source)) {
            currentPool = s.currentPool;
        }
        for (const k of Object.keys(poolPityState)) {
            poolPityState[k] = restorePity(s.poolPityState?.[k], POOL_CONFIG[k]);
        }
        for (const group of Object.keys(sharedPity)) {
            const oldChartered = group === 'chartered' ? s.sharedSixPityNonStandard : 0;
            const selected = POOL_CONFIG[s.currentPool];
            const oldFive = selected?.kind === group ? poolPityState[selected.key].drawsWithoutFive : 0;
            sharedPity[group] = {
                five: counter(s.sharedPity?.[group]?.five ?? oldFive, PITY_FIVE - 1),
                six: counter(s.sharedPity?.[group]?.six ?? oldChartered, HARD_PITY_SIX - 1)
            };
        }
        originalArt = s.originalArt === true;
        totalDraws = counter(s.totalDraws, Math.floor(Number.MAX_SAFE_INTEGER / COST_PER_DRAW));
        totalCost = totalDraws * COST_PER_DRAW;
        for (const [name, stat] of Object.entries(s.sixStarCounts || {})) {
            if (stat && typeof stat === 'object' && !Object.hasOwn(Object.prototype, name)) {
                const unit = name === '俊衛' ? '駿衛' : name;
                const old = sixStarCounts[unit] || { draws: 0, tokens: 0 };
                sixStarCounts[unit] = { draws: old.draws + counter(stat.draws), tokens: old.tokens + counter(stat.tokens) };
            }
        }
        if (Array.isArray(s.historyRecords)) {
            historyRecords = s.historyRecords.filter(r => r && [4, 5, 6].includes(r.star)
                && typeof r.result === 'string').slice(0, HISTORY_LIMIT);
        }
        els.skipLeverToggle.checked = s.skipLever === true;
    } catch {
        // Do not overwrite an unreadable save with an empty default state.
        canPersist = false;
        $('storageWarning').hidden = false;
    }
}

/* ===== Pity model (single source of truth) ===== */
function freshPityState(pool) {
    return {
        drawsWithoutFive: 0, drawsWithoutSix: 0,
        drawsWithoutFeatured6: 0, featured6CounterActive: Boolean(pool.featured6),
        drawsSinceTokenCounterStart: 0, tokensObtained: 0
    };
}

function initPoolState() {
    poolPityState = Object.fromEntries(
        Object.entries(POOL_CONFIG).map(([k, p]) => [k, freshPityState(p)])
    );
}

const isSharedPool = (poolKey) => poolKey !== 'standard';

function sixRateFor(pity) {
    const bonus = pity.drawsWithoutSix >= SOFT_PITY_START
        ? (pity.drawsWithoutSix - (SOFT_PITY_START - 1)) * SOFT_PITY_STEP : 0;
    return Math.min(BASE_SIX_RATE + bonus, 100);
}

function featuredDue(pity, pool) {
    return Boolean(pool.featured6) && pity.featured6CounterActive
        && pity.drawsWithoutFeatured6 >= FEATURED_GUARANTEE - 1;
}

// Use the same counter for soft pity, hard pity and the number displayed.
function nextSixRate(pity, pool, poolKey, shared) {
    const misses = isSharedPool(poolKey) ? shared : pity.drawsWithoutSix;
    if (misses >= HARD_PITY_SIX - 1 || featuredDue(pity, pool)) return 100;
    return sixRateFor({ drawsWithoutSix: misses });
}

function drawUnitByStar(star, pool) {
    const candidates = pool.units[star] || [];
    if (!candidates.length) return '';
    if (star !== 6 || !pool.featured6 || !candidates.includes(pool.featured6) || candidates.length === 1) {
        return candidates[Math.floor(Math.random() * candidates.length)];
    }
    if (Math.random() < 0.5) return pool.featured6;
    const others = candidates.filter((n) => n !== pool.featured6);
    return others[Math.floor(Math.random() * others.length)];
}

/**
 * Roll `times` draws against a cloned pity state, without touching live state.
 * Used both for the lever preview (glow) and for the committed draw, so the
 * probability logic exists exactly once.
 */
function simulateBatch(times, pool, sourcePity, poolKey, sharedBase = sourcePity.drawsWithoutSix) {
    const pity = { ...sourcePity };
    let shared = sharedBase;
    if (isSharedPool(poolKey)) pity.drawsWithoutSix = shared;
    const records = [];
    let maxStar = 4;

    for (let i = 0; i < times; i++) {
        const sixRate = nextSixRate(pity, pool, poolKey, shared);
        const rand = Math.random() * 100;
        let star = 4;
        if (rand < sixRate) star = 6;
        else if (rand < sixRate + FIVE_RATE) star = 5;

        const forceFeatured = featuredDue(pity, pool);
        if (pity.drawsWithoutFive >= PITY_FIVE - 1 && star < 5) star = 5;

        const result = forceFeatured ? pool.featured6 : drawUnitByStar(star, pool);

        pity.drawsWithoutFive = star >= 5 ? 0 : pity.drawsWithoutFive + 1;
        pity.drawsWithoutSix = star === 6 ? 0 : pity.drawsWithoutSix + 1;
        if (isSharedPool(poolKey)) shared = pity.drawsWithoutSix;

        if (pool.featured6 && pity.featured6CounterActive) {
            if (result === pool.featured6) pity.featured6CounterActive = false;
            else pity.drawsWithoutFeatured6 += 1;
        }

        let token = false;
        if (pool.featured6) {
            pity.drawsSinceTokenCounterStart += 1;
            if (pity.drawsSinceTokenCounterStart >= TOKEN_CYCLE) {
                pity.drawsSinceTokenCounterStart = 0;
                pity.tokensObtained += 1;
                token = true;
            }
        }

        records.push({ star, result, tokenObtained: token, tokenIndex: pity.tokensObtained });
        maxStar = Math.max(maxStar, star);
    }
    return { records, maxStar, pity, shared };
}

/* ===== Rendering helpers ===== */
function textEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function setImageWithFallback(imageEl, candidates, onLoaded, onExhausted) {
    let idx = 0;
    const tryNext = () => {
        if (idx >= candidates.length) { if (onExhausted) onExhausted(); return; }
        const path = candidates[idx++];
        imageEl.onload = () => { imageEl.onload = imageEl.onerror = null; if (onLoaded) onLoaded(path); };
        imageEl.onerror = tryNext;
        imageEl.src = path;
    };
    tryNext();
}

function setVisualGlow(star) {
    els.characterVisual.className = 'character-visual' + (star ? ` visual-glow-${Math.min(star, 6)}` : '');
}

function updateCharacterVisual(unitName, star, poolKey) {
    els.characterVisual.dataset.result = 'one';
    els.characterStrip.hidden = true;
    els.characterStrip.innerHTML = '';
    els.characterImage.onload = els.characterImage.onerror = null;
    els.characterImage.hidden = true;
    els.characterImage.removeAttribute('src');
    els.characterImage.style.objectPosition = getImageFocus(unitName, poolKey);
    setVisualGlow(star);
    setImageWithFallback(els.characterImage, getImageCandidates(unitName, poolKey),
        () => {
            els.characterImage.hidden = false;
            els.characterPlaceholder.textContent = '';
            els.characterCaption.textContent = `★${star} ${unitName}`;
            els.characterCaption.style.display = 'inline-flex';
        },
        () => {
            els.characterImage.hidden = true;
            els.characterImage.removeAttribute('src');
            els.characterPlaceholder.textContent = unitName;
            els.characterCaption.textContent = `★${star} ${unitName}`;
            els.characterCaption.style.display = 'inline-flex';
        });
}

function updateCharacterStrip(records, poolKey) {
    els.characterVisual.dataset.result = 'ten';
    els.characterImage.onload = els.characterImage.onerror = null;
    els.characterImage.hidden = true;
    els.characterImage.removeAttribute('src');
    els.characterCaption.style.display = 'none';
    els.characterPlaceholder.textContent = '';
    els.characterStrip.innerHTML = '';
    els.characterStrip.hidden = false;
    setVisualGlow(0);

    records.slice(0, 10).forEach((record) => {
        const tile = textEl('div', `character-tile rarity-${record.star}`);
        const img = textEl('img', 'character-tile-image');
        img.alt = `★${record.star} ${record.result}`;
        img.style.objectPosition = getImageFocus(record.result, poolKey);
        const fallback = textEl('div', 'character-tile-fallback', `★${record.star}\n${record.result}`);
        setImageWithFallback(img, getImageCandidates(record.result, poolKey),
            () => { img.hidden = false; fallback.style.display = 'none'; },
            () => { img.hidden = true; fallback.style.display = 'flex'; });
        tile.append(img, fallback);
        els.characterStrip.appendChild(tile);
    });
}

/* ===== Panels ===== */
function renderSixStarStats() {
    const entries = Object.entries(sixStarCounts).sort((a, b) => {
        const ta = (a[1].draws || 0) + (a[1].tokens || 0);
        const tb = (b[1].draws || 0) + (b[1].tokens || 0);
        return tb - ta || a[0].localeCompare(b[0], 'zh-Hant');
    });
    els.sixStarStats.innerHTML = '';
    els.sixStarStats.appendChild(textEl('div', 'sixstar-title', '六星統計'));
    if (!entries.length) {
        els.sixStarStats.appendChild(textEl('div', 'sixstar-item sixstar-empty', '尚未抽到六星'));
        return;
    }
    for (const [name, stat] of entries) {
        const total = (stat.draws || 0) + (stat.tokens || 0);
        const maxed = total >= TOKEN_POTENTIAL_CAP;
        const line = textEl('div', 'sixstar-item');
        line.append(
            document.createTextNode(name + ' '),
            textEl('span', 'sixstar-mark' + (maxed ? ' maxed' : ''), stat.tokens > 0 ? `${stat.draws}+${stat.tokens}` : `${stat.draws}`)
        );
        if (maxed) line.appendChild(textEl('span', 'sixstar-full', '已滿潛'));
        els.sixStarStats.appendChild(line);
    }
}

function historyCSV(records) {
    const rows = [['抽次', '卡池', '星級', '幹員', '信物幹員', '信物序號']];
    for (const r of records) {
        rows.push([r.drawNumber ?? '', r.poolTitle || '舊紀錄', r.star, r.result,
            r.tokenObtained ? r.tokenUnit || '' : '', r.tokenObtained ? r.tokenIndex : '']);
    }
    const quote = value => {
        const text = String(value ?? '');
        const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
        return '"' + safe.replaceAll('"', '""') + '"';
    };
    return '\uFEFF' + rows.map(row => row.map(quote).join(',')).join('\r\n');
}

function downloadHistory() {
    if (!historyRecords.length) return;
    const file = new Blob([historyCSV(historyRecords)], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = 'zmd-history.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function renderHistory() {
    $('historyCount').textContent = historyRecords.length;
    els.exportHistory.disabled = !historyRecords.length;
    els.exportHistory.textContent = historyRecords.length
        ? `匯出最近 ${historyRecords.length} 抽 CSV` : '匯出紀錄 CSV';
    els.historyList.innerHTML = '';
    if (!historyRecords.length) {
        els.historyList.appendChild(textEl('div', 'history-empty', '近期抽取紀錄...'));
        return;
    }
    for (const r of historyRecords) {
        const entry = textEl('div', `history-item rarity-${r.star}`);
        const label = r.drawNumber ? `#${r.drawNumber} · ${r.poolTitle}` : '舊紀錄';
        entry.appendChild(textEl('small', 'history-source', label));
        entry.appendChild(document.createTextNode(`★${r.star} ${r.result}`));
        if (r.tokenObtained) {
            const maxed = r.tokenIndex >= TOKEN_POTENTIAL_CAP;
            entry.append(
                document.createTextNode(' '),
                textEl('span', 'token-mark' + (maxed ? ' maxed' : ''), `M+${r.tokenIndex}`)
            );
            if (maxed) entry.append(document.createTextNode(' '), textEl('span', 'token-full', '已滿潛'));
        }
        els.historyList.appendChild(entry);
    }
}

function updatePityIndicator() {
    const pool = POOL_CONFIG[currentPool];
    if (!pool) return;
    const pity = visiblePity(pool, poolPityState[currentPool], sharedPity);
    const rate = nextSixRate(pity, pool, currentPool, pity.drawsWithoutSix);
    els.pityIndicator.replaceChildren();
    const numbers = [
        ['下一抽六星率', rate.toFixed(1) + '%'],
        ['五星以上保底', PITY_FIVE - pity.drawsWithoutFive + ' 抽'],
        ['六星保底', HARD_PITY_SIX - pity.drawsWithoutSix + ' 抽']
    ];
    for (const [label, value] of numbers) {
        const cell = textEl('div', 'counter');
        cell.append(textEl('span', '', label), textEl('strong', '', value));
        els.pityIndicator.append(cell);
    }
    const featured = pool.featured6;
    $('guarantee').textContent = !featured ? '常駐池進度獨立，不含當期限定幹員。'
        : pity.featured6CounterActive
            ? `首次保證　${FEATURED_GUARANTEE - pity.drawsWithoutFeatured6} 抽內必得 ${featured}`
            : `已獲得當期幹員　距離下一枚信物 ${TOKEN_CYCLE - pity.drawsSinceTokenCounterStart} 抽`;
    $('progress').value = pity.drawsWithoutSix;
}

function updateCostBadge() {
    els.costBadge.textContent = `嵌晶玉 ${totalCost.toLocaleString('zh-TW')}　共 ${totalDraws} 抽`;
    const originite = totalCost / 75;
    $('costEstimate').textContent = `模擬換算：約 ${originite.toFixed(2)} 源石 ／ NT$${(originite * 10.3).toFixed(2)}（僅供示意）`;
}

function renderPoolTabs() {
    els.sidebar.replaceChildren();
    const all = Object.values(POOL_CONFIG);
    const ordered = [...all.filter(p => p.event && p.event.source === bulletin?.source),
        ...all.filter(p => p.kind === 'standard'),
        ...all.filter(p => p.kind !== 'standard' && (!p.event || p.event.source !== bulletin?.source))];
    for (const [slot, pool] of ordered.entries()) {
        const tab = textEl('button', 'pool-tab');
        tab.tabIndex = pool.key === currentPool ? 0 : -1;
        tab.type = 'button';
        tab.dataset.pool = pool.key;
        tab.dataset.kind = pool.kind;
        tab.dataset.portrait = String(slot % 4);
        tab.title = pool.title;
        tab.setAttribute('aria-pressed', String(pool.key === currentPool));
        tab.append(textEl('span', 'pool-tab-sub', bannerStatus(pool, bulletin) + ' / ' + TYPES[pool.kind]),
                   textEl('strong', 'pool-tab-label', pool.featured6 || '基礎尋訪'),
                   textEl('span', 'pool-tab-title', pool.tabLabel));
        tab.addEventListener('click', () => switchPool(pool.key));
        els.sidebar.appendChild(tab);
    }
}

function showCampaign(pool) {
    els.characterImage.onload = els.characterImage.onerror = null;
    els.characterImage.removeAttribute('src');
    els.characterImage.hidden = els.characterStrip.hidden = true;
    els.characterStrip.replaceChildren();
    els.characterCaption.style.display = 'none';
    els.characterPlaceholder.textContent = pool.featured6 || '常駐';
    els.characterVisual.dataset.result = 'campaign';
    els.characterVisual.dataset.kind = pool.kind;
    $('featuredName').textContent = pool.featured6 || '基礎尋訪';
    $('campaignTag').textContent = pool.featured6 ? '★★★★★★  /  PICK UP' : 'STANDARD  /  06';
    setVisualGlow(0);
}

function showMetadata(pool) {
    const e = pool.event;
    const status = bannerStatus(pool, bulletin);
    $('category').textContent = TYPES[pool.kind] + (e?.edition ? ' #' + e.edition : '');
    $('scheduleStatus').textContent = status;
    els.infoText.textContent = e
        ? `${dateTW(e.startsAt)}${e.estimatedStart ? '（預計維護後）' : ''} 至 ${e.endsAt ? dateTW(e.endsAt) : '下次維護前'} · UTC+8`
        : pool.kind === 'standard' ? '固定模擬名單 · 進度獨立' : '歷史卡池，僅供回顧模擬。';
    $('sourceLink').hidden = !e;
    if (e) $('sourceLink').href = NOTICE + e.source;
    $('checkedAt').textContent = bulletin ? '公告核對 ' + dateTW(bulletin.checkedAt) + ' UTC+8' : '無可用的公告快照';
    $('sourceState').hidden = Boolean(bulletin) && status !== '待核對';
    $('sourceState').textContent = bulletin
        ? '上次核對已超過 36 小時或裝置時間異常，請查閱官方公告。'
        : '公告資料無法驗證，僅顯示本機設定；不代表現正開放。';
    $('rosterHeading').textContent = pool.title;
    $('versionName').textContent = e ? '版本：' + e.version : '本機名單';
    $('sixRoster').textContent = pool.units[6].join('、');
    $('groupRule').textContent = pool.kind === 'standard' ? '常駐池獨立計數。'
        : TYPES[pool.kind] + '內共用五星、六星保底。' + (pool.kind === 'refactor'
            ? '同名重構的首次保證和信物進度會延續。' : '首次保證和信物進度各池獨立。');
}

function switchPool(poolKey) {
    const pool = POOL_CONFIG[poolKey];
    if (!pool || drawInProgress()) return;
    currentPool = poolKey;
    els.infoTitle.textContent = pool.title;
    els.infoSubtitle.textContent = pool.subtitle;
    document.documentElement.style.setProperty('--pool-accent', pool.subtitleColor);
    document.querySelectorAll('.pool-tab').forEach(tab => {
        const active = tab.dataset.pool === poolKey;
        tab.classList.toggle('active', active);
        tab.tabIndex = active ? 0 : -1;
        tab.setAttribute('aria-pressed', String(active));
        if (active) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    showCampaign(pool);
    showMetadata(pool);
    updatePityIndicator();
    saveState();
}

/* ===== Draw flow ===== */
function bumpSixStar(name, field) {
    if (!sixStarCounts[name]) sixStarCounts[name] = { draws: 0, tokens: 0 };
    sixStarCounts[name][field] += 1;
}

function commitBatch(batch, pool, { reveal = true } = {}) {
    poolPityState[pool.key] = batch.pity;
    if (sharedPity[pool.kind]) {
        sharedPity[pool.kind] = { five: batch.pity.drawsWithoutFive, six: batch.shared };
    }
    totalCost += batch.records.length * COST_PER_DRAW;
    totalDraws += batch.records.length;

    for (const r of batch.records) {
        r.isNew = r.star === 6 && !(sixStarCounts[r.result]?.draws);
        if (r.star === 6) bumpSixStar(r.result, 'draws');
        if (r.tokenObtained && pool.featured6) bumpSixStar(pool.featured6, 'tokens');
    }
    // Keep newest first without reversing the reveal order or assigning old rows a guessed pool.
    const added = batch.records.map((r, i) => ({
        ...r, drawNumber: totalDraws - batch.records.length + i + 1,
        poolTitle: pool.title, tokenUnit: r.tokenObtained ? pool.featured6 : null
    }));
    historyRecords = [...added.reverse(), ...historyRecords].slice(0, HISTORY_LIMIT);

    if (batch.records.length >= 10) updateCharacterStrip(batch.records, currentPool);
    else if (batch.records.length) {
        const best = batch.records.reduce((a, b) => (b.star > a.star ? b : a));
        updateCharacterVisual(best.result, best.star, currentPool);
    }

    renderSixStarStats();
    renderHistory();
    updatePityIndicator();
    updateCostBadge();
    announce(batch.records);
    saveState();
    if (reveal) showReveal(batch.records, pool);
}

function announce(records) {
    if (!els.liveRegion) return;
    const six = records.filter((r) => r.star === 6).map((r) => r.result);
    els.liveRegion.textContent = six.length
        ? `抽取完成，獲得六星：${six.join('、')}`
        : `抽取完成，共 ${records.length} 抽`;
}

function drawInProgress() {
    return pending !== null || podTimer !== null || revealOpen;
}

function gacha(times) {
    const pool = POOL_CONFIG[currentPool];
    if (!pool || drawInProgress()) return;
    const pity = visiblePity(pool, poolPityState[currentPool], sharedPity);
    const batch = simulateBatch(times, pool, pity, currentPool, pity.drawsWithoutSix);

    if (els.skipLeverToggle.checked) { commitBatch(batch, pool, { reveal: false }); return; }

    pending = batch;
    drawTrigger = document.activeElement;
    els.main.inert = true;
    els.lever.style.transition = 'none';
    els.lever.style.transform = 'rotate(0deg)';
    clearLeverGlow();
    els.pullOverlay.style.display = 'flex';
    els.lever.focus({ preventScroll: true });
}

function executeDraw() {
    els.pullOverlay.style.display = 'none';
    clearLeverGlow();
    if (!pending) return;
    const batch = pending;
    pending = null;
    const pool = POOL_CONFIG[currentPool];
    commitBatch(batch, pool, { reveal: false });
    playPodTransition(batch, pool);
}

/* Orbital drop-pod segment between the switch and the reveal,
   mirroring the in-game sequence. Click to skip. */
let podTimer = null;
function playPodTransition(batch, pool) {
    const reduced = typeof window !== 'undefined' && window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || !els.podOverlay) { showReveal(batch.records, pool); return; }
    els.podOverlay.hidden = false;
    $('podSkip').focus({ preventScroll: true });
    els.podOverlay.dataset.star = String(batch.maxStar);
    els.podOverlay.classList.remove('landed');
    void els.podOverlay.offsetWidth;
    els.podOverlay.classList.add('landed');
    const finish = () => {
        clearTimeout(podTimer);
        podTimer = null;
        els.podOverlay.hidden = true;
        els.podOverlay.removeEventListener('click', finish);
        els.podOverlay.removeEventListener('keydown', skip);
        showReveal(batch.records, pool);
    };
    const skip = (event) => {
        if (['Escape', 'Enter', ' '].includes(event.key)) {
            event.preventDefault();
            finish();
        }
    };
    els.podOverlay.addEventListener('keydown', skip);
    els.podOverlay.addEventListener('click', finish);
    podTimer = setTimeout(finish, 1550);
}

function cancelDraw() {
    clearTimeout(switchTimer);
    switchTimer = null;
    els.pullOverlay.classList.remove('switch-fired');
    els.main.inert = false;
    drawTrigger?.focus({ preventScroll: true });
    drawTrigger = null;
    els.pullOverlay.style.display = 'none';
    clearLeverGlow();
    pending = null;
}

function resetTracking() {
    if (drawInProgress()) return;
    if (totalDraws && !window.confirm('確定重置所有卡池的花費、保底和紀錄？請先匯出需要保留的紀錄。')) return;
    totalCost = 0; totalDraws = 0;
    sixStarCounts = {}; historyRecords = [];
    sharedPity = newSharedPity();
    initPoolState();
    showCampaign(POOL_CONFIG[currentPool]);
    renderSixStarStats(); renderHistory(); updatePityIndicator(); updateCostBadge();
    saveState();
}


/* ===== Reveal演出 ===== */
let revealOpen = false;
let revealTimers = [];

function clearRevealTimers() { revealTimers.forEach(clearTimeout); revealTimers = []; }

function rarityLabel(star) { return '★'.repeat(star); }

function buildRevealImage(record, poolKey, className) {
    const wrap = textEl('div', className);
    // Decorative, locally drawn scout silhouettes, never a claim of operator likeness.
    let variant = 0;
    for (const ch of record.result) variant = (Math.imul(31, variant) + ch.codePointAt(0)) >>> 0;
    wrap.dataset.figure = String(variant % 4);
    wrap.setAttribute('aria-hidden', 'true');
    const img = textEl('img', className + '-img');
    img.alt = '';
    img.hidden = true;
    img.style.objectPosition = getImageFocus(record.result, poolKey);
    const fallback = textEl('div', className + '-fallback');
    fallback.appendChild(textEl('span', 'dispatch-portrait'));
    setImageWithFallback(img, getImageCandidates(record.result, poolKey),
        () => { img.hidden = false; fallback.style.display = 'none'; },
        () => { img.hidden = true; fallback.style.display = 'flex'; });
    wrap.append(img, fallback);
    return wrap;
}

function showReveal(records, pool) {
    if (!els.revealOverlay) return;
    clearRevealTimers();
    revealOpen = true;
    els.revealOverlay.hidden = false;
    els.revealOverlay.dataset.maxStar = String(Math.max(...records.map((r) => r.star)));
    els.revealPool.textContent = pool ? pool.title : '';
    els.revealStage.innerHTML = '';
    els.revealClose.hidden = true;

    const reduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (records.length === 1) {
        els.revealSkip.hidden = true;
        const single = buildSingleReveal(records[0]);
        els.revealStage.appendChild(single);
        if (reduced) single.classList.add('lit');
        else revealTimers.push(setTimeout(() => single.classList.add('lit'), 580));
        els.revealClose.hidden = false;
        els.revealClose.focus({ preventScroll: true });
        return;
    }

    els.revealSkip.hidden = false;
    els.revealSkip.focus({ preventScroll: true });
    const strips = records.map((record, i) => buildRevealStrip(record, i));
    strips.forEach((strip) => els.revealStage.appendChild(strip));
    let litCount = 0;
    const lightStrip = (i) => {
        if (strips[i].classList.contains('lit')) return;
        exposeStrip(strips[i]);
        litCount += 1;
        if (litCount === strips.length) presentSixStars(records, strips);
    };
    strips.forEach((strip, i) => strip.addEventListener('click', () => lightStrip(i)));
    if (reduced) { finishReveal(); return; }
    strips.forEach((_, i) => revealTimers.push(setTimeout(() => lightStrip(i), 420 + i * 205)));
}

let returnToStrips = null;

function exposeStrip(strip) {
    strip.classList.add('lit');
    strip.querySelector('.reveal-strip-meta').removeAttribute('aria-hidden');
    strip.setAttribute('aria-label', strip.dataset.resultLabel);
}

function presentSixStars(records, strips) {
    const sixes = records.filter((r) => r.star === 6);
    if (!sixes.length) { finishReveal(); return; }
    let nextIndex = 0;
    returnToStrips = () => {
        els.revealStage.replaceChildren(...strips);
        returnToStrips = null;
    };
    const next = () => {
        if (nextIndex >= sixes.length) { finishReveal(); return; }
        const splash = buildSingleReveal(sixes[nextIndex++]);
        els.revealStage.replaceChildren(splash);
        revealTimers.push(setTimeout(() => splash.classList.add('lit'), 460));
        revealTimers.push(setTimeout(next, 1450));
    };
    revealTimers.push(setTimeout(next, 370));
}

function buildSingleReveal(record) {
    const root = textEl('div', `reveal-single rarity-${record.star}`);
    const info = textEl('div', 'reveal-single-info');
    info.append(
        textEl('div', 'reveal-stars', rarityLabel(record.star)),
        textEl('div', 'reveal-name', record.result),
        textEl('div', 'reveal-sub', record.star === 6 ? '六星幹員' : record.star === 5 ? '五星幹員' : '四星幹員')
    );
    if (record.isNew) info.appendChild(textEl('div', 'reveal-badge new', 'NEW'));
    if (record.tokenObtained) info.appendChild(textEl('div', 'reveal-badge token', `信物 M+${record.tokenIndex}`));
    root.append(buildRevealImage(record, currentPool, 'reveal-single-art'), info);
    return root;
}

function buildRevealStrip(record, index) {
    const strip = textEl('div', `reveal-strip rarity-${record.star}`);
    strip.setAttribute('role', 'button');
    strip.tabIndex = 0;
    strip.setAttribute('aria-label', `揭示第 ${index + 1} 個結果`);
    strip.dataset.resultLabel = `第 ${index + 1} 個結果：${record.star} 星 ${record.result}` +
        (record.isNew ? '，首次獲得' : '') +
        (record.tokenObtained ? `，信物 M+${record.tokenIndex}` : '');
    strip.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            strip.click();
        }
    });
    const art = buildRevealImage(record, currentPool, 'reveal-strip-art');
    const meta = textEl('div', 'reveal-strip-meta');
    meta.setAttribute('aria-hidden', 'true');
    meta.append(
        textEl('span', 'reveal-strip-stars', rarityLabel(record.star)),
        textEl('span', 'reveal-strip-name', record.result)
    );
    if (record.isNew) meta.appendChild(textEl('span', 'reveal-badge new small', 'NEW'));
    if (record.tokenObtained) meta.appendChild(textEl('span', 'reveal-badge token small', `M+${record.tokenIndex}`));
    strip.append(art, meta);
    return strip;
}

function finishReveal() {
    clearRevealTimers();
    returnToStrips?.();
    els.revealStage.querySelectorAll('.reveal-strip').forEach(exposeStrip);
    els.revealSkip.hidden = true;
    els.revealClose.hidden = false;
    els.revealClose.focus({ preventScroll: true });
}

function closeReveal() {
    clearRevealTimers();
    revealOpen = false;
    returnToStrips = null;
    els.main.inert = false;
    drawTrigger?.focus({ preventScroll: true });
    drawTrigger = null;
    if (els.revealOverlay) els.revealOverlay.hidden = true;
}

/* ===== Lever ===== */
function glowClass(star, soft) { return `${soft ? 'pre-glow' : 'glow'}-${Math.min(star, 6)}`; }

function applyLeverGlow(star, soft) {
    clearLeverGlow();
    const cls = glowClass(star, soft);
    els.lever.classList.add(cls);
    els.leverContainer.classList.add(cls);
}

function clearLeverGlow() {
    const all = ['glow-4', 'glow-5', 'glow-6', 'pre-glow-4', 'pre-glow-5', 'pre-glow-6'];
    els.lever.classList.remove(...all);
    els.leverContainer.classList.remove(...all);
}

function updateLeverGlowByProgress(progress, star) {
    if (progress < 0.3) clearLeverGlow();
    else applyLeverGlow(star, progress < 0.58);
}

/* Knife-switch: drag rotates the arm around its pivot with resistance. */
const SWITCH_MAX_ANGLE = 68;
const SWITCH_TRIGGER_ANGLE = 58;

function computeSwitchAngle(deltaY) {
    const d = Math.max(0, deltaY);
    // two-stage resistance: easy first third, heavier after
    const stage = 110;
    const deg = d <= stage ? d * 0.34 : stage * 0.34 + (d - stage) * 0.22;
    return Math.min(deg, SWITCH_MAX_ANGLE);
}

function setSwitchAngle(deg, animate) {
    els.lever.style.transition = animate ? 'transform 0.28s cubic-bezier(0.3, 1.4, 0.5, 1)' : 'none';
    els.lever.style.transform = `rotate(${deg}deg)`;
}

function fireSwitch() {
    if (!pending || switchTimer !== null) return;
    setSwitchAngle(SWITCH_MAX_ANGLE + 4, true);
    els.pullOverlay.classList.add('switch-fired');
    switchTimer = setTimeout(() => {
        switchTimer = null;
        els.pullOverlay.classList.remove('switch-fired');
        executeDraw();
        setSwitchAngle(0, false);
    }, 240);
}

// Custom full-screen stages lock their focus without affecting the native dialogs.
function keepFocusInside(overlay) {
    overlay.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return;
        const targets = [...overlay.querySelectorAll('button, [tabindex="0"]')]
            .filter(node => !node.hidden && !node.disabled && node.getClientRects().length);
        const first = targets[0];
        const last = targets.at(-1);
        if (event.shiftKey && event.target === first && last) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && event.target === last && first) { event.preventDefault(); first.focus(); }
    });
}

function setupLeverControls() {
    let dragging = false, startY = 0;

    els.lever.addEventListener('pointerdown', (e) => {
        dragging = true; startY = e.clientY;
        els.lever.setPointerCapture(e.pointerId);
        els.lever.style.transition = 'none';
        clearLeverGlow();
        e.preventDefault();
    });
    els.lever.addEventListener('pointermove', (e) => {
        if (!dragging || !pending) return;
        const angle = computeSwitchAngle(e.clientY - startY);
        els.lever.style.transform = `rotate(${angle}deg)`;
        updateLeverGlowByProgress(angle / SWITCH_MAX_ANGLE, pending.maxStar);
        if (angle >= SWITCH_TRIGGER_ANGLE) { dragging = false; fireSwitch(); }
    });
    const endDrag = () => {
        if (!dragging) return;
        dragging = false; clearLeverGlow();
        setSwitchAngle(0, true);
        setTimeout(() => { els.lever.style.transition = 'none'; }, 300);
    };
    els.lever.addEventListener('pointerup', endDrag);
    els.lever.addEventListener('pointercancel', endDrag);
    els.lever.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (pending) fireSwitch(); }
    });
    $('pullConfirm').addEventListener('click', fireSwitch);
    $('pullCancel').addEventListener('click', cancelDraw);
    els.pullOverlay.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); cancelDraw(); }
    });
    els.pullOverlay.addEventListener('pointerdown', (e) => {
        if (e.target === els.pullOverlay) cancelDraw();
    });
}

/* ===== Init ===== */
async function initApp() {
    ['sidebar', 'characterVisual', 'characterImage', 'characterStrip', 'characterPlaceholder',
     'characterCaption', 'infoPanel', 'infoTitle', 'infoSubtitle', 'infoText', 'pityIndicator',
     'sixStarStats', 'historyList', 'costBadge', 'lever', 'skipLeverToggle', 'liveRegion', 'revealStage', 'revealPool', 'revealSkip', 'revealClose']
        .forEach((id) => { els[id] = $(id); });
    els.main = document.querySelector('.main-container');
    els.exportHistory = $('exportHistory');
    els.exportHistory.addEventListener('click', downloadHistory);
    els.pullOverlay = $('pull-overlay');
    els.revealOverlay = $('reveal-overlay');
    els.podOverlay = $('pod-overlay');
    els.leverContainer = document.querySelector('.switch-panel');

    let jsonConfig = null;
    try {
        const res = await fetch('config.json', { cache: 'no-cache' });
        if (res.ok) jsonConfig = await res.json();
    } catch { jsonConfig = null; }

    canPersist = Boolean(jsonConfig && Array.isArray(jsonConfig.pools) && jsonConfig.pools.length);
    normalizeConfig(canPersist ? jsonConfig : DEFAULT_CONFIG);
    initPoolState();
    currentPool = Object.keys(POOL_CONFIG)[0] || '';
    if (canPersist) loadState();
    if (!bulletin || !canPersist) {
        canPersist = false;
        $('storageWarning').hidden = false;
    }
    $('legacyArt').checked = originalArt;
    $('legacyArt').addEventListener('change', (event) => {
        originalArt = event.target.checked;
        showCampaign(POOL_CONFIG[currentPool]);
        saveState();
    });
    $('openHistory').addEventListener('click', () => $('historyDialog').showModal());
    $('openRules').addEventListener('click', () => $('rulesDialog').showModal());
    document.querySelectorAll('[data-close]').forEach(btn => {
        btn.addEventListener('click', () => btn.closest('dialog').close());
    });
    document.querySelector('.sidebar').addEventListener('keydown', e => {
        if (!e.target.closest('.pool-tab')) return;
        if (!['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const tabs = [...els.sidebar.querySelectorAll('.pool-tab')];
        const step = ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 1;
        const index = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
            : (tabs.indexOf(e.target.closest('.pool-tab')) + step + tabs.length) % tabs.length;
        tabs[index].focus();
        tabs[index].click();
    });
    renderPoolTabs();
    if (currentPool) switchPool(currentPool);
    const refreshLabels = () => {
        document.querySelectorAll('.pool-tab').forEach(tab => {
            const pool = POOL_CONFIG[tab.dataset.pool];
            tab.querySelector('.pool-tab-sub').textContent = bannerStatus(pool, bulletin) + ' / ' + TYPES[pool.kind];
        });
        if (currentPool) showMetadata(POOL_CONFIG[currentPool]);
    };
    window.addEventListener('focus', refreshLabels);
    setInterval(refreshLabels, 60_000);

    document.querySelectorAll('[data-draw]').forEach((btn) => {
        btn.disabled = !currentPool;
        btn.addEventListener('click', () => gacha(Number(btn.dataset.draw)));
    });
    $('resetBtn').addEventListener('click', resetTracking);
    els.revealSkip.addEventListener('click', finishReveal);
    els.revealClose.addEventListener('click', closeReveal);
    els.revealOverlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeReveal(); });
    els.skipLeverToggle.addEventListener('change', saveState);

    updateCostBadge();
    renderSixStarStats();
    renderHistory();
    setupLeverControls();
    [els.pullOverlay, els.podOverlay, els.revealOverlay].forEach(keepFocusInside);
}

if (typeof document !== 'undefined') initApp();

/* Node test hook (no-op in browser) */
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { parseBulletin, bannerStatus, visiblePity, nextSixRate, historyCSV, restorePity, computeSwitchAngle, SWITCH_TRIGGER_ANGLE, simulateBatch, sixRateFor, freshPityState, normalizeConfig, gacha, switchPool, executeDraw, closeReveal, getPoolConfig: () => POOL_CONFIG, getState: () => ({ currentPool, totalCost, totalDraws, historyRecords, poolPityState }) };
}
