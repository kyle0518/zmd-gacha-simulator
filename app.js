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
let currentPool = '';
let poolPityState = {};
let sharedPity = newSharedPity();
let bulletin = null;
let liveNotice = null;
let pendingLiveSnapshot = null;
let archivedPoolPity = {};
let officialArtEnabled = true;
let resultArtEnabled = false;
let drawProposal = null;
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

/* ===== Publisher-hosted art (visual metadata only; no requester/draw data) ===== */
const OFFICIAL_GALLERY = 'https://endfield.gryphline.com/zh-tw/operator';
const PORTRAIT_BASE = 'https://web-static.hg-cdn.com/endfield/official-v4/_next/static/media/';
const NOTICE_ART_BASE = 'https://web-static.hg-cdn.com/upload/image/';
const ART_ALIASES = new Map([['庄方宜', '莊方宜']]);
const PORTRAITS = new Map([
    ["伊馮", { file: "yvonne.9695c304.png", codename: "Yvonne" }],
    ["卡繆", { file: "camille.a26b2443.png", codename: "Camille" }],
    ["小刻", { file: "sweetpie.b91ebec1.png", codename: "Kay" }],
    ["弭弗", { file: "mifu.e1d79970.png", codename: "Mi Fu" }],
    ["提弗洛斯", { file: "typhoea.87cfb4cd.png", codename: "Typhoeus" }],
    ["梨諾", { file: "liino.8d027d2a.png", codename: "Liino" }],
    ["洛西", { file: "rossi.c58b721b.png", codename: "Rossi" }],
    ["湯湯", { file: "tangtang.b5cd99e9.png", codename: "Tangtang" }],
    ["潔爾佩塔", { file: "gilberta.724f3503.png", codename: "Gilberta" }],
    ["祀", { file: "jsspsi.19ec05d9.png", codename: "Si" }],
    ["莊方宜", { file: "zhuangfy.50a608b8.png", codename: "Zhuang Fangyi" }],
    ["萊萬汀", { file: "laevatain.edd103d4.png", codename: "Laevatain" }],
    ["訣", { file: "lizhiyan.7ada7b83.png", codename: "Arcane" }],
]);
const RESULT_EXTRA_PORTRAITS = new Map([
    ['明河', 'minghe.372272bd.png'],
    ['艾爾黛拉', 'ardelia.565c75af.png'],
    ['餘燼', 'ember.6391acf9.png'],
    ['別禮', 'lastrite.3860f541.png'],
    ['黎風', 'lifeng.ef41bc3a.png'],
    ['駿衛', 'pogranichnik.80f2ddbb.png'],
    ['佩麗卡', 'prelica.d0bbdb53.png'],
    ['弧光', 'arclight.e31580d7.png'],
    ['艾維文娜', 'avywenna.2a592659.png'],
    ['大潘', 'dapan.7cdb6a4e.png'],
    ['陳千語', 'chen.b0afd1ba.png'],
    ['狼衛', 'wulfgard.609a252f.png'],
    ['賽希', 'xaihi.9ba3eb36.png'],
    ['晝雪', 'snowshine.bb2c0bdc.png'],
    ['阿列什', 'alesh.d7f457d2.png'],
    ['秋栗', 'akekuri.3603d013.png'],
    ['卡契爾', 'catcher.bc6bcfaa.png'],
    ['埃特拉', 'estella.38c423af.png'],
    ['螢石', 'fluorite.5a8add29.png'],
    ['安塔爾', 'antal.763c87e4.png'],
]);
const FULL_PORTRAITS = new Map([
    ['小刻', 'sweetpie.ad91fcd9.webp'],
    ['潔爾佩塔', 'gilberta.92aa17d4.png'],
    ['洛西', 'rossi.b7ae95b5.png']
]);
const BANNER_ART = new Map([
    ['chartered|鍛砧、行囊與蜜糖|小刻', { article: '5204', file: '20261123/bf198a86e01eed12a7f5a31ed8259fd9.png' }],
    ['refactor|致每一個飄遊之願|潔爾佩塔', { article: '8992', file: '20261123/c82971abefb662374826aaab28097d44.png' }]
]);

function allowedOfficialImage(url) {
    if (typeof url !== 'string') return false;
    return /^https:\/\/web-static\.hg-cdn\.com\/(?:endfield\/official-v4\/_next\/static\/media\/[a-z0-9_-]+\.[a-f0-9]{8}\.(?:png|webp)|upload\/image\/[0-9]{8}\/[a-f0-9]{32}\.png)$/.test(url);
}

function artForPool(pool) {
    if (!pool?.featured6) return null;
    const name = ART_ALIASES.get(pool.featured6) || pool.featured6;
    const portrait = PORTRAITS.get(name);
    const banner = BANNER_ART.get([pool.kind, pool.title, name].join('|'));
    if (!portrait && !banner) return null;
    const portraitURL = portrait ? PORTRAIT_BASE + portrait.file : '';
    const fullFile = FULL_PORTRAITS.get(name);
    const fullURL = fullFile ? PORTRAIT_BASE + fullFile : '';
    const bannerURL = banner ? NOTICE_ART_BASE + banner.file : '';
    return {
        name, codename: portrait?.codename || '',
        portrait: allowedOfficialImage(portraitURL) ? portraitURL : '',
        hero: allowedOfficialImage(fullURL) ? fullURL : allowedOfficialImage(portraitURL) ? portraitURL : '',
        banner: allowedOfficialImage(bannerURL) ? bannerURL : '',
        gallerySource: OFFICIAL_GALLERY,
        bannerSource: banner ? NOTICE + banner.article : ''
    };
}

function resetOfficialImage(img) {
    img.onload = img.onerror = null;
    img.removeAttribute('src');
    img.classList.remove('is-loaded');
    img.hidden = true;
}

function showOfficialImage(img, url, { thumbnail = false, low = false, load, fails } = {}) {
    resetOfficialImage(img);
    if (!url || !allowedOfficialImage(url)) return;
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.loading = thumbnail ? 'lazy' : 'eager';
    img.fetchPriority = thumbnail || low ? 'low' : img.id === 'campaignImage' ? 'high' : 'auto';
    img.hidden = false;
    img.onload = () => {
        if (img.getAttribute('src') !== url) return;
        img.classList.add('is-loaded');
        load?.();
    };
    img.onerror = () => {
        if (img.getAttribute('src') !== url) return;
        resetOfficialImage(img);
        fails?.();
    };
    img.src = url;
}

function renderCampaignArt(pool) {
    const cover = $('campaignImage'), backdrop = $('bannerArt'), credit = $('artCredit');
    const fallback = $('artFallback');
    const art = officialArtEnabled && bulletin ? artForPool(pool) : null;
    const intended = currentPool;
    const sources = new Set();
    let pending = Number(Boolean(art?.hero)) + Number(Boolean(art?.banner));
    credit.hidden = true;
    els.characterVisual.dataset.banner = '';
    function settle(source, success) {
        if (currentPool !== intended) return;
        pending--;
        if (success && source) sources.add(source);
        const sourceHref = sources.has(art?.bannerSource) ? art.bannerSource : sources.has(art?.gallerySource) ? art.gallerySource : '';
        credit.hidden = !sourceHref;
        if (sourceHref) credit.href = sourceHref;
        if (art?.bannerSource && sources.has(art.bannerSource)) {
            els.characterVisual.dataset.banner = art.bannerSource === NOTICE + '5204' ? 'kay-composition' : 'notice';
        }
        fallback.hidden = sources.size > 0;
        fallback.textContent = pending > 0 ? '載入官方圖片…' : '官方圖片暫時無法載入';
    }
    fallback.hidden = false;
    fallback.textContent = !officialArtEnabled ? '官方圖片已關閉' : art ? '載入官方圖片…' : '沒有可驗證的官方圖片';
    cover.classList.toggle('is-full', Boolean(art?.hero && art.hero !== art.portrait));
    showOfficialImage(cover, art?.hero, {
        load: () => settle(art.gallerySource, true), fails: () => settle(art.gallerySource, false)
    });
    showOfficialImage(backdrop, art?.banner, {
        load: () => settle(art.bannerSource, true), fails: () => settle(art.bannerSource, false)
    });
    $('featuredCodename').textContent = art?.codename || '';

}

/* ===== Optional result portraits ===== */
// The only caller that schedules requests is a public pool selection or an
// explicit setting change. Reveal code can see only the decoded pixel cache.
const RESULT_PORTRAIT_WIDTH = 303;
const RESULT_PORTRAIT_HEIGHT = 386;
const RESULT_PORTRAIT_LIMIT = 31;
const RESULT_CACHE_LIMIT = 36;
const RESULT_REQUEST_LIMIT = 4;
const resultPortraits = new Map();
const resultArtRequests = new Map();
const failedResultArt = new Set();
let resultArtPlan = [];
let resultArtQueue = [];

function resultPortraitPlan(pool) {
    const names = new Set();
    for (const tier of [4, 5, 6]) {
        if (!Array.isArray(pool?.units?.[tier])) continue;
        for (const name of pool.units[tier]) names.add(ART_ALIASES.get(name) || name);
    }
    return [...names].sort().flatMap(name => {
        const file = PORTRAITS.get(name)?.file || RESULT_EXTRA_PORTRAITS.get(name);
        const url = file ? PORTRAIT_BASE + file : '';
        return allowedOfficialImage(url) ? [{ name, url }] : [];
    }).slice(0, RESULT_PORTRAIT_LIMIT);
}

function updateResultArtStatus() {
    const available = officialArtEnabled && Boolean(bulletin);
    $('resultArtToggle').disabled = $('showPortraits').disabled = !available;
    $('showPortraits').checked = $('resultArtToggle').checked = resultArtEnabled;
    $('resultArtStatus').textContent = !available ? '需啟用官方卡池圖片，且公告資料須可核對。'
        : !resultArtEnabled ? '預設關閉；只在同意後預載卡池公開名單。'
        : !resultArtPlan.length ? '此卡池沒有可核對的立繪。'
        : `本池已載入 ${resultArtPlan.filter(({name}) => resultPortraits.has(name)).length} / ${resultArtPlan.length} 張；未載入的結果以文字顯示。`;
}

function clearResultArt() {
    for (const img of resultArtRequests.values()) resetOfficialImage(img);
    resultArtRequests.clear();
    resultPortraits.clear();
    failedResultArt.clear();
    resultArtPlan = resultArtQueue = [];
}

function prepareResultArt(pool) {
    if (!officialArtEnabled || !resultArtEnabled || !bulletin) {
        clearResultArt();
        updateResultArtStatus();
        return;
    }
    resultArtPlan = resultPortraitPlan(pool);
    resultArtQueue = resultArtPlan.filter(({name}) => !resultPortraits.has(name)
        && !resultArtRequests.has(name) && !failedResultArt.has(name));
    dispatchResultArt();
}

function dispatchResultArt() {
    while (resultArtRequests.size < RESULT_REQUEST_LIMIT && resultArtQueue.length) {
        const {name, url} = resultArtQueue.shift();
        const img = document.createElement('img');
        resultArtRequests.set(name, img);
        const settle = (loaded) => {
            if (resultArtRequests.get(name) !== img) return;
            resultArtRequests.delete(name);
            // The official Catcher portrait is a narrower 281×386.
            const expectedWidth = name === '卡契爾' ? 281 : RESULT_PORTRAIT_WIDTH;
            if (loaded && img.naturalWidth === expectedWidth && img.naturalHeight === RESULT_PORTRAIT_HEIGHT) {
                const pixels = document.createElement('canvas');
                pixels.width = expectedWidth; pixels.height = RESULT_PORTRAIT_HEIGHT;
                const ctx = pixels.getContext('2d');
                if (ctx) {
                    ctx.drawImage(img, 0, 0);
                    if (resultPortraits.size >= RESULT_CACHE_LIMIT) resultPortraits.delete(resultPortraits.keys().next().value);
                    resultPortraits.set(name, pixels);
                }
            }
            if (!resultPortraits.has(name)) failedResultArt.add(name);
            resetOfficialImage(img);
            dispatchResultArt();
        };
        showOfficialImage(img, url, { low: true, load: () => settle(true), fails: () => settle(false) });
    }
    updateResultArtStatus();
}

function copyResultPortrait(name, className) {
    if (!officialArtEnabled || !resultArtEnabled) return null;
    const pixels = resultPortraits.get(ART_ALIASES.get(name) || name);
    if (!pixels) return null;
    const canvas = textEl('canvas', className);
    canvas.width = pixels.width; canvas.height = pixels.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(pixels, 0, 0);
    return canvas;
}

/* ===== Persistence ===== */
function saveState() {
    if (!canPersist) return;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            currentPool, poolPityState: { ...archivedPoolPity, ...poolPityState }, sharedPity, officialArtEnabled, resultArtEnabled, bulletinSource: bulletin?.source,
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
        // A browser may lose its separate news cache. Never erase saved progress for a
        // temporarily unavailable event when saving draws made on the fallback snapshot.
        for (const [k,p] of Object.entries(s.poolPityState || {})) {
            if (/^tw-[0-9a-f]{16}$/.test(k) && !Object.hasOwn(poolPityState,k))
                archivedPoolPity[k] = restorePity(p, { featured6: true });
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
        officialArtEnabled = s.officialArtEnabled !== false;
        resultArtEnabled = s.resultArtEnabled === true;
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

function setVisualGlow(star) {
    els.characterVisual.className = 'character-visual' + (star ? ' visual-glow-' + Math.min(star, 6) : '');
}

function updateCharacterVisual(unitName, star) {
    els.characterVisual.dataset.result = 'one';
    els.characterStrip.hidden = true;
    els.characterStrip.replaceChildren();
    els.characterImage.hidden = true;
    setVisualGlow(star);
    els.characterCaption.textContent = '★' + star + ' ' + unitName;
    els.characterCaption.style.display = 'inline-flex';
}

function updateCharacterStrip(records) {
    els.characterVisual.dataset.result = 'ten';
    els.characterImage.hidden = true;
    els.characterCaption.style.display = 'none';
    els.characterStrip.replaceChildren();
    els.characterStrip.hidden = false;
    setVisualGlow(0);
    records.slice(0, 10).forEach(record => {
        const tile = textEl('div', 'character-tile rarity-' + record.star);
        tile.appendChild(textEl('div','character-tile-fallback','★' + record.star + '\n' + record.result));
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
        const art = officialArtEnabled && bulletin && pool.event?.source === bulletin.source ? artForPool(pool) : null;
        if (art?.portrait) {
            const thumb = textEl('img','pool-thumb');
            thumb.alt = '';
            showOfficialImage(thumb, art.portrait, { thumbnail: true });
            tab.appendChild(thumb);
        }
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
    renderCampaignArt(pool);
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
    $('checkedAt').textContent = bulletin
        ? (liveNotice === true ? '本次已核對官方公告 ' : '上次公告核對 ') + dateTW(bulletin.checkedAt) + ' UTC+8'
        : '無可用的公告快照';
    $('sourceState').hidden = Boolean(bulletin) && liveNotice === true && status !== '待核對';
    $('sourceState').textContent = bulletin
        ? (pendingLiveSnapshot ? '有新的官方公告，為免中斷本次操作，尚未切換卡池。'
            : liveNotice === 'checking' ? '正在向官方核對；你可以先使用上次快照。'
            : liveNotice === false ? '本次未能核對官方公告，顯示上次快照；請以公告原文為準。'
            : '上次核對已超過 36 小時或裝置時間異常，請查閱官方公告。')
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
    prepareResultArt(pool);
    updatePityIndicator();
    saveState();
}

/* ===== Draw flow ===== */
function bumpSixStar(name, field) {
    if (!sixStarCounts[name]) sixStarCounts[name] = { draws: 0, tokens: 0 };
    sixStarCounts[name][field] += 1;
}

function commitBatch(batch, pool, { reveal = true, announceNow = !reveal } = {}) {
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

    if (batch.records.length >= 10) updateCharacterStrip(batch.records);
    else if (batch.records.length) {
        const best = batch.records.reduce((a, b) => (b.star > a.star ? b : a));
        updateCharacterVisual(best.result, best.star);
    }

    renderSixStarStats();
    renderHistory();
    updatePityIndicator();
    updateCostBadge();
    if (announceNow) announce(batch.records);
    else els.liveRegion.textContent = '';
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
    return drawProposal !== null || pending !== null || podTimer !== null || revealOpen;
}

function requestDraw(times) {
    if (![1, 10].includes(times) || !POOL_CONFIG[currentPool] || drawInProgress()) return;
    if (els.skipLeverToggle.checked) { gacha(times); return; }
    const dialog = $('spendDialog');
    const cost = (times * COST_PER_DRAW).toLocaleString('zh-TW');
    drawProposal = { times, trigger: document.activeElement };
    dialog.returnValue = '';
    $('spendText').textContent = '是否使用 ' + cost + ' 模擬嵌晶玉進行尋訪？';
    $('spendAmount').textContent = times === 1 ? '01 / 尋訪一次' : '10 / 尋訪十次';
    dialog.showModal();
    $('confirmSpend').focus({ preventScroll: true });
}

function gacha(times, trigger = document.activeElement) {
    const pool = POOL_CONFIG[currentPool];
    if (!pool || drawInProgress()) return;
    const pity = visiblePity(pool, poolPityState[currentPool], sharedPity);
    const batch = simulateBatch(times, pool, pity, currentPool, pity.drawsWithoutSix);

    if (els.skipLeverToggle.checked) { commitBatch(batch, pool, { reveal: false }); return; }

    pending = batch;
    drawTrigger = trigger;
    els.main.inert = true;
    els.pullOverlay.style.display = 'flex';
    els.lever.style.transform = '';
    switchView = globalThis.RecruitmentCinema?.mountSwitch(els.pullOverlay, els.lever, SWITCH_LATCH_MS);
    els.lever.focus({ preventScroll: true });
}

function executeDraw(skipDrop = false) {
    closeSwitch();
    if (!pending) return;
    const batch = pending;
    pending = null;
    const pool = POOL_CONFIG[currentPool];
    commitBatch(batch, pool, { reveal: false, announceNow: false });
    if (skipDrop) showReveal(batch.records, pool, true);
    else playPodTransition(batch, pool);
}

/* Orbital drop-pod segment between the switch and the reveal.
   The explicit skip control always goes directly to the committed results. */
const SWITCH_LATCH_MS = 360;
const FLIGHT_SHOTS = [['orbit', 1900], ['descent', 2850], ['sky', 1830], ['ground', 2450]];
let podTimer = null;
let switchView;
function playPodTransition(batch, pool) {
    const reduced = typeof window !== 'undefined' && window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || !els.podOverlay) { showReveal(batch.records, pool); return; }
    const overlay = els.podOverlay;
    overlay.hidden = false;
    overlay.dataset.star = String(batch.maxStar);
    const film = globalThis.RecruitmentCinema?.flight(overlay, batch.records.map(record => record.star));
    if (!film) {
        overlay.hidden = true;
        showReveal(batch.records, pool);
        return;
    }
    const skipButton = $('podSkip');
    const finish = (instant) => {
        clearTimeout(podTimer);
        podTimer = null;
        film.stop();
        overlay.hidden = true;
        skipButton.removeEventListener('click', jump);
        overlay.removeEventListener('keydown', skipKey);
        showReveal(batch.records, pool, instant);
    };
    const jump = () => finish(true);
    const skipKey = (event) => {
        if (event.key === 'Escape') { event.preventDefault(); jump(); }
    };
    function cut(index) {
        if (index === FLIGHT_SHOTS.length) return finish(false);
        const [name, duration] = FLIGHT_SHOTS[index];
        overlay.dataset.shot = name;
        film.cut(name, duration);
        podTimer = setTimeout(() => cut(index + 1), duration);
    }
    overlay.addEventListener('keydown', skipKey);
    skipButton.addEventListener('click', jump);
    skipButton.focus({ preventScroll: true });
    cut(0);
}

function closeSwitch() {
    switchView?.stop();
    switchView = null;
    els.pullOverlay.style.display = 'none';
}

function cancelDraw() {
    clearTimeout(switchTimer);
    switchTimer = null;
    els.main.inert = false;
    drawTrigger?.focus({ preventScroll: true });
    drawTrigger = null;
    closeSwitch();
    pending = null;
}

function resetTracking() {
    if (drawInProgress()) return;
    if (totalDraws && !window.confirm('確定重置所有卡池的花費、保底和紀錄？請先匯出需要保留的紀錄。')) return;
    totalCost = 0; totalDraws = 0;
    sixStarCounts = {}; historyRecords = [];
    sharedPity = newSharedPity();
    archivedPoolPity = {};
    initPoolState();
    showCampaign(POOL_CONFIG[currentPool]);
    renderSixStarStats(); renderHistory(); updatePityIndicator(); updateCostBadge();
    saveState();
}


/* ===== Reveal演出 ===== */
let revealOpen = false;
let revealBatch = null;
let revealTimer = null;
const RARITY_SCAN_MS = {4: 730, 5: 930, 6: 1450};
const CHAMBER_LIGHTS_MS = {4: 420, 5: 570, 6: 950};

function cancelRevealTimer() {
    clearTimeout(revealTimer);
    revealTimer = null;
}

function afterRevealDelay(callback, ms) {
    cancelRevealTimer();
    revealTimer = setTimeout(() => {
        revealTimer = null;
        callback();
    }, ms);
}

function rarityLabel(star) { return '★'.repeat(star); }

// Result rendering never sets an image URL or fetches; it draws already-decoded pixels.
function buildRevealMark(record, className) {
    const wrap = textEl('div', className);
    wrap.setAttribute('aria-hidden', 'true');
    const portrait = copyResultPortrait(record.result, className + '-img');
    wrap.classList.toggle('has-publisher-portrait', Boolean(portrait));
    wrap.appendChild(portrait || textEl('span', 'reveal-mark', '0' + record.star));
    return wrap;
}

function showReveal(records, pool, instant = false) {
    if (!els.revealOverlay || !records.length) return;
    cancelRevealTimer();
    revealOpen = true;
    revealBatch = { records, index: 0 };
    els.revealOverlay.hidden = false;
    els.revealPool.textContent = els.revealPool.title = pool ? pool.title : '';
    els.revealClose.hidden = true;
    els.revealAnnounce.textContent = '';
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || instant) { finishReveal(); return; }
    showCurrentCard();
}

function showCurrentCard() {
    if (!revealBatch) return;
    const {records, index} = revealBatch;
    const record = records[index];
    const preview = $('rarityPreview');
    els.revealOverlay.dataset.scene = 'scan';
    els.revealOverlay.dataset.cardStar = String(record.star);
    els.revealOverlay.dataset.cardIndex = String(index + 1);
    els.revealStage.replaceChildren();
    $('resultHints').textContent = records.length === 1 ? '模擬結果' : `第 ${index + 1} / ${records.length} 位`;
    els.revealAnnounce.textContent = '';
    preview.replaceChildren(...Array.from({length:record.star}, () => textEl('span','rarity-sigil')));
    preview.hidden = false;
    els.revealNext.hidden = true;
    els.revealSkip.hidden = false;
    els.revealSkip.focus({ preventScroll: true });

    // 1.7 footage shows each operator's rarity, then their chamber, in draw order.
    // The browser's explicit Next control and transition duration are local UI choices.
    afterRevealDelay(() => {
        preview.hidden = true;
        const chamber = setChamber(record);
        afterRevealDelay(() => {
            chamber.classList.add('lit');
            els.revealAnnounce.textContent = `第 ${index + 1} 位，${record.star} 星 ${record.result}`;
            if (records.length === 1) {
                els.revealSkip.hidden = true;
                els.revealClose.hidden = false;
                els.revealClose.focus({ preventScroll: true });
            } else {
                els.revealNext.textContent = index === records.length - 1 ? '查看十抽結果' : '下一位';
                els.revealNext.hidden = false;
                els.revealNext.focus({ preventScroll: true });
            }
        }, CHAMBER_LIGHTS_MS[record.star]);
    }, RARITY_SCAN_MS[record.star]);
}

function setChamber(record) {
    els.revealOverlay.dataset.scene = 'chamber';
    const chamber = buildSingleReveal(record);
    els.revealStage.replaceChildren(chamber);
    globalThis.RecruitmentCinema?.chamber(chamber.querySelector('.chamber-structure'));
    return chamber;
}

function advanceReveal() {
    if (!revealBatch || els.revealNext.hidden || els.revealOverlay.dataset.scene !== 'chamber') return;
    if (revealBatch.index >= revealBatch.records.length - 1) { finishReveal(); return; }
    revealBatch.index++;
    showCurrentCard();
}

function exposeStrip(strip) {
    strip.classList.add('lit');
    strip.querySelector('.reveal-strip-meta').removeAttribute('aria-hidden');
    strip.setAttribute('aria-label', strip.dataset.resultLabel);
}

function buildSingleReveal(record) {
    const root = textEl('div', `reveal-single rarity-${record.star}`);
    const info = textEl('div', 'reveal-single-info');
    const designation = textEl('div', 'reveal-nameplate');
    designation.append(textEl('span','reveal-sub',record.star + ' 星幹員'), textEl('strong','reveal-name',record.result));
    if (record.isNew) info.appendChild(textEl('div', 'reveal-badge new', 'NEW'));
    info.append(designation, textEl('div', 'reveal-stars', rarityLabel(record.star)));
    if (record.tokenObtained) info.appendChild(textEl('div', 'reveal-badge token', `信物 M+${record.tokenIndex}`));
    const room = textEl('div','chamber-structure');
    room.setAttribute('aria-hidden','true');
    root.append(room, buildRevealMark(record, 'reveal-single-art'), info);
    return root;
}

function buildRevealStrip(record, index) {
    const strip = textEl('div', `reveal-strip rarity-${record.star}`);
    strip.setAttribute('role', 'group');
    strip.dataset.resultLabel = `第 ${index + 1} 個結果：${record.star} 星 ${record.result}` +
        (record.isNew ? '，首次獲得' : '') +
        (record.tokenObtained ? `，信物 M+${record.tokenIndex}` : '');
    const art = buildRevealMark(record, 'reveal-strip-art');
    const meta = textEl('div', 'reveal-strip-meta');
    meta.setAttribute('aria-hidden', 'true');
    const position = textEl('span', 'reveal-strip-ordinal', String(index + 1).padStart(2,'0'));
    position.setAttribute('aria-hidden', 'true');
    meta.append(position, textEl('span', 'reveal-strip-stars', rarityLabel(record.star)),
        textEl('span', 'reveal-strip-name', record.result));
    const flags = textEl('div', 'reveal-strip-flags');
    if (record.isNew) flags.appendChild(textEl('span', 'reveal-badge new small', 'NEW'));
    if (record.tokenObtained) flags.appendChild(textEl('span', 'reveal-badge token small', `M+${record.tokenIndex}`));
    meta.appendChild(flags);
    strip.append(art, meta);
    return strip;
}

function finishReveal() {
    if (!revealBatch) return;
    cancelRevealTimer();
    const {records} = revealBatch;
    $('rarityPreview').hidden = true;
    delete els.revealOverlay.dataset.cardStar;
    delete els.revealOverlay.dataset.cardIndex;
    if (records.length === 1) {
        setChamber(records[0]).classList.add('lit');
        $('resultHints').textContent = '模擬結果';
    } else {
        els.revealOverlay.dataset.scene = 'cards';
        const strips = records.map(buildRevealStrip);
        strips.forEach(exposeStrip);
        els.revealStage.replaceChildren(...strips);
        $('resultHints').textContent = '模擬結果 · 依抽取順序';
    }
    els.revealAnnounce.textContent = `已揭示 ${records.length} 位，顯示結果`;
    els.revealNext.hidden = true;
    els.revealSkip.hidden = true;
    els.revealClose.hidden = false;
    els.revealClose.focus({ preventScroll: true });
}

function closeReveal() {
    cancelRevealTimer();
    revealOpen = false;
    revealBatch = null;
    globalThis.RecruitmentCinema?.release();
    $('rarityPreview').hidden = true;
    els.main.inert = false;
    drawTrigger?.focus({ preventScroll: true });
    drawTrigger = null;
    if (els.revealOverlay) {
        els.revealOverlay.hidden = true;
        els.revealAnnounce.textContent = '';
        els.revealStage.replaceChildren();
    }
}

/* ===== Lever ===== */
// Map a vertical drag to crank travel with two stages of resistance.
const SWITCH_MAX_ANGLE = 68;
const SWITCH_TRIGGER_ANGLE = 58;

function computeSwitchAngle(deltaY) {
    const d = Math.max(0, deltaY);
    // two-stage resistance: easy first third, heavier after
    const stage = 110;
    const deg = d <= stage ? d * 0.34 : stage * 0.34 + (d - stage) * 0.22;
    return Math.min(deg, SWITCH_MAX_ANGLE);
}

function moveSwitch(progress, animate = false) {
    if (switchView) switchView.set(progress, pending.maxStar, animate);
    else els.lever.style.transform = 'translate(-50%, calc(-50% + ' + progress*45 + 'vh)) rotate(9deg)';
}

function fireSwitch() {
    if (!pending || switchTimer !== null) return;
    moveSwitch(1, true);
    switchTimer = setTimeout(() => {
        switchTimer = null;
        executeDraw();
    }, SWITCH_LATCH_MS);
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
    let pointer = null, startY = 0;

    els.lever.addEventListener('pointerdown', (e) => {
        if (!pending || switchTimer !== null || !e.isPrimary || e.button !== 0) return;
        pointer = e.pointerId;
        startY = e.clientY;
        els.lever.setPointerCapture(pointer);
        e.preventDefault();
    });
    els.lever.addEventListener('pointermove', (e) => {
        if (pointer !== e.pointerId || !pending || switchTimer !== null) return;
        const travel = switchView?.travel || innerHeight * .45;
        const angle = computeSwitchAngle((e.clientY - startY) * 245 / travel);
        moveSwitch(angle / SWITCH_MAX_ANGLE);
        if (angle >= SWITCH_TRIGGER_ANGLE) { pointer = null; fireSwitch(); }
    });
    const endDrag = (e) => {
        if (pointer !== e.pointerId) return;
        pointer = null;
        if (pending && switchTimer === null) moveSwitch(0, true);
    };
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        els.lever.addEventListener(event, endDrag);
    }
    els.lever.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (pending) fireSwitch(); }
    });
    $('pullConfirm').addEventListener('click', fireSwitch);
    $('pullSkip').addEventListener('click', () => {
        if (!pending) return;
        clearTimeout(switchTimer);
        switchTimer = null;
        executeDraw(true);
    });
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
     'sixStarStats', 'historyList', 'costBadge', 'lever', 'skipLeverToggle', 'liveRegion', 'revealStage', 'revealPool', 'revealSkip', 'revealNext', 'revealClose', 'revealAnnounce']
        .forEach((id) => { els[id] = $(id); });
    els.main = document.querySelector('.main-container');
    els.exportHistory = $('exportHistory');
    els.exportHistory.addEventListener('click', downloadHistory);
    els.pullOverlay = $('pull-overlay');
    els.revealOverlay = $('reveal-overlay');
    els.podOverlay = $('pod-overlay');

    let jsonConfig = null;
    try {
        const res = await fetch('config.json', { cache: 'no-cache' });
        if (res.ok) jsonConfig = await res.json();
    } catch { jsonConfig = null; }

    canPersist = Boolean(jsonConfig && Array.isArray(jsonConfig.pools) && jsonConfig.pools.length);
    const shipped = canPersist && parseBulletin(jsonConfig.official);
    let storage;
    if (shipped) {
        try { storage = window.localStorage; } catch { /* disabled by browser policy */ }
        jsonConfig = { ...jsonConfig, official: LiveBulletins.lastVerified(shipped,parseBulletin,storage) };
        liveNotice = 'checking';
    }
    normalizeConfig(canPersist ? jsonConfig : DEFAULT_CONFIG);
    initPoolState();
    currentPool = Object.keys(POOL_CONFIG)[0] || '';
    if (canPersist) loadState();
    if (!bulletin || !canPersist) {
        canPersist = false;
        $('storageWarning').hidden = false;
    }
    $('officialArtToggle').checked = officialArtEnabled;
    $('officialArtToggle').addEventListener('change', (event) => {
        officialArtEnabled = event.target.checked;
        if (!POOL_CONFIG[currentPool]) return;
        renderPoolTabs();
        switchPool(currentPool);
    });
    for (const control of [$('resultArtToggle'), $('showPortraits')]) {
        control.checked = resultArtEnabled;
        control.addEventListener('change', () => {
            resultArtEnabled = control.checked;
            prepareResultArt(POOL_CONFIG[currentPool]);
            saveState();
        });
    }
    $('cancelSpend').addEventListener('click', () => $('spendDialog').close('cancel'));
    $('confirmSpend').addEventListener('click', () => $('spendDialog').close('confirm'));
    $('spendDialog').addEventListener('close', event => {
        const proposal = drawProposal;
        drawProposal = null;
        if (proposal && event.currentTarget.returnValue === 'confirm') gacha(proposal.times, proposal.trigger);
        else proposal?.trigger?.focus({ preventScroll: true });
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

    if (shipped) {
        let interacted=false;
        const touched=()=>{interacted=true;};
        const signals=['pointerdown','keydown'];
        for (const key of signals) document.addEventListener(key,touched,{capture:true,once:true});
        const applyBtn=$('applyNews');
        const applyNews=()=>{
            if (!pendingLiveSnapshot || drawInProgress() || document.querySelector('dialog[open]')) return;
            const previous=bulletin, next=pendingLiveSnapshot, oldPool=currentPool, oldPity=poolPityState;
            pendingLiveSnapshot=null; applyBtn.hidden=true; liveNotice=true;
            normalizeConfig({...jsonConfig,official:next});
            initPoolState();
            for (const [k,pool] of Object.entries(POOL_CONFIG)) {
                const prior=oldPity[k] || archivedPoolPity[k];
                if(prior) poolPityState[k]=restorePity(prior,pool);
                delete archivedPoolPity[k];
            }
            currentPool=previous.source===next.source && Object.hasOwn(POOL_CONFIG,oldPool) ? oldPool : Object.keys(POOL_CONFIG)[0];
            renderPoolTabs(); switchPool(currentPool);
        };
        applyBtn.addEventListener('click',applyNews);
        LiveBulletins.refresh(shipped,parseBulletin,storage).then(updated=>{
            if(!updated.live) {liveNotice=false;refreshLabels();return;}
            if(bulletin.source===updated.snapshot.source && JSON.stringify(bulletin.events)===JSON.stringify(updated.snapshot.events)) {
                bulletin=updated.snapshot; liveNotice=true; refreshLabels(); return;
            }
            pendingLiveSnapshot=updated.snapshot;
            if(!interacted) applyNews();
            if(pendingLiveSnapshot) {applyBtn.hidden=false;refreshLabels();}
        }).catch(()=>{liveNotice=false;refreshLabels();}).finally(()=>{
            for(const key of signals) document.removeEventListener(key,touched,true);
        });
    }

    document.querySelectorAll('[data-draw]').forEach((btn) => {
        btn.disabled = !currentPool;
        btn.addEventListener('click', () => requestDraw(Number(btn.dataset.draw)));
    });
    $('resetBtn').addEventListener('click', resetTracking);
    els.revealSkip.addEventListener('click', finishReveal);
    els.revealNext.addEventListener('click', advanceReveal);
    els.revealClose.addEventListener('click', closeReveal);
    els.revealOverlay.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            if (e.repeat) return;
            if (els.revealClose.hidden) finishReveal();
            else closeReveal();
        } else if (e.key === 'ArrowRight' && !els.revealNext.hidden && !e.repeat) {
            e.preventDefault();
            advanceReveal();
        }
    });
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
    module.exports = { artForPool, allowedOfficialImage, resultPortraitPlan, parseBulletin, bannerStatus, visiblePity, nextSixRate, historyCSV, restorePity, computeSwitchAngle, SWITCH_TRIGGER_ANGLE, simulateBatch, sixRateFor, freshPityState, normalizeConfig, gacha, switchPool, executeDraw, closeReveal, getPoolConfig: () => POOL_CONFIG, getState: () => ({ currentPool, totalCost, totalDraws, historyRecords, poolPityState }) };
}
