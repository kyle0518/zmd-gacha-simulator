'use strict';
/* Focused regression tests for the pity model. Run: node --test tests/gacha.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { computeSwitchAngle, SWITCH_TRIGGER_ANGLE, simulateBatch, sixRateFor, freshPityState, normalizeConfig, getPoolConfig } =
    require(path.join(__dirname, '..', 'app.js'));

const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
normalizeConfig(config);
const pools = getPoolConfig();
const renewal = pools.renewal;
const standard = pools.standard;

test('config: historical 萬物更新 is still available', () => {
    assert.equal(renewal.title, '萬物更新');
    assert.equal(renewal.featured6, '祀');
    assert.deepEqual(renewal.units[6].slice(-3), ['祀', '提弗洛斯', '梨諾']);
});

test('soft pity: rate is 0.8% before 65 and rises after', () => {
    assert.equal(sixRateFor({ drawsWithoutSix: 0 }), 0.8);
    assert.equal(sixRateFor({ drawsWithoutSix: 64 }), 0.8);
    assert.equal(sixRateFor({ drawsWithoutSix: 65 }), 5.8);
});

test('hard pity: 80th draw without a 6-star is guaranteed 6-star', () => {
    const pity = { ...freshPityState(standard), drawsWithoutSix: 79, drawsWithoutFive: 0 };
    const batch = simulateBatch(1, standard, pity, 'standard', 0);
    assert.equal(batch.records[0].star, 6);
    assert.equal(batch.pity.drawsWithoutSix, 0);
});

test('five-star pity: 10th draw without a 5-star+ is at least 5-star', () => {
    const pity = { ...freshPityState(standard), drawsWithoutFive: 9, drawsWithoutSix: 0 };
    const batch = simulateBatch(1, standard, pity, 'standard', 0);
    assert.ok(batch.records[0].star >= 5);
});

test('featured guarantee: 120th draw yields the featured 6-star', () => {
    const pity = { ...freshPityState(renewal), drawsWithoutFeatured6: 119 };
    const batch = simulateBatch(1, renewal, pity, 'renewal', 0);
    assert.equal(batch.records[0].result, '祀');
    assert.equal(batch.pity.featured6CounterActive, false);
});

test('token: 240th draw on a featured banner grants a token', () => {
    const pity = { ...freshPityState(renewal), drawsSinceTokenCounterStart: 239 };
    const batch = simulateBatch(1, renewal, pity, 'renewal', 0);
    assert.equal(batch.records[0].tokenObtained, true);
    assert.equal(batch.pity.tokensObtained, 1);
});

test('simulation does not mutate the source pity state', () => {
    const pity = freshPityState(renewal);
    simulateBatch(10, renewal, pity, 'renewal', 0);
    assert.deepEqual(pity, freshPityState(renewal));
});

test('every element id looked up in app.js exists in index.html', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    const lookedUp = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
    // ids registered via the els[...] init list
    const listMatch = js.match(/\[\s*'sidebar'[\s\S]*?'\]\s*\.forEach/);
    assert.ok(listMatch, 'els init list not found');
    for (const m of listMatch[0].matchAll(/'([A-Za-z][A-Za-z0-9-]*)'/g)) lookedUp.add(m[1]);
    for (const id of lookedUp) assert.ok(htmlIds.has(id), `app.js looks up #${id} but index.html has no such id`);
});

test('knife switch: drag angle has resistance and clamps at max', () => {
    assert.equal(computeSwitchAngle(-50), 0);
    assert.equal(computeSwitchAngle(0), 0);
    assert.ok(computeSwitchAngle(110) < 110 * 0.5, 'angle should lag behind drag distance');
    assert.equal(computeSwitchAngle(10000), 68);
    assert.ok(SWITCH_TRIGGER_ANGLE < 68);
});

test('publisher portraits are bound to known operators and announcement art to the exact banner', () => {
    const { artForPool, allowedOfficialImage } = require('../app.js');
    // Authored historical pools have verified art. Newly published notices
    // can legitimately feature an as-yet unknown operator and use fallback.
    for (const entry of config.pools) {
        const pool = pools[entry.key];
        if (!pool.featured6) continue;
        const result = artForPool(pool);
        assert.ok(result && allowedOfficialImage(result.portrait) && allowedOfficialImage(result.hero), pool.featured6);
    }
    for (const pool of Object.values(pools)) {
        const result = artForPool(pool);
        if (!result) continue;
        for (const url of [result.portrait, result.hero, result.banner].filter(Boolean)) {
            assert.ok(allowedOfficialImage(url), pool.featured6);
        }
    }
    const kay = Object.values(pools).find(p => p.featured6 === '小刻');
    assert.ok(kay && artForPool(kay).banner);
    assert.match(artForPool(kay).hero, /sweetpie\.ad91fcd9\.webp$/);
    assert.equal(artForPool(kay).bannerSource, 'https://endfield.gryphline.com/zh-tw/news/5204');
    assert.equal(artForPool({...kay, title: '其他卡池'}).banner, '');
    assert.equal(artForPool({...kay, featured6: '不存在的幹員'}), null);
    assert.equal(artForPool(pools.standard), null);
    for (const bad of ['https://patchwiki.biligame.com/image.png', 'https://web-static.hg-cdn.com.evil.test/x.png',
        'https://web-static.hg-cdn.com/upload/image/foo.png', 'http://web-static.hg-cdn.com/upload/image/20261123/bf198a86e01eed12a7f5a31ed8259fd9.png',
        'https://web-static.hg-cdn.com/upload/image/20261123/bf198a86e01eed12a7f5a31ed8259fd9.png?history=private']) {
        assert.equal(allowedOfficialImage(bad), false);
    }
});

const { nextSixRate, historyCSV, restorePity } = require('../app.js');

test('moving between featured pools carries soft pity, not a stale per-pool miss count', (t) => {
    t.mock.method(Math, 'random', () => 0.045);
    const fresh = freshPityState(renewal);
    assert.equal(nextSixRate(fresh, renewal, 'renewal', 65), 5.8);
    const first = simulateBatch(1, renewal, fresh, 'renewal', 65);
    assert.equal(first.records[0].star, 6);
    assert.equal(first.shared, 0);
    const stale = { ...fresh, drawsWithoutSix: 70 };
    const second = simulateBatch(1, pools.winterhunt, stale, 'winterhunt', first.shared);
    assert.notEqual(second.records[0].star, 6);
    assert.equal(second.shared, 1);
    assert.equal(second.pity.drawsWithoutSix, 1);
    assert.equal(stale.drawsWithoutSix, 70);
});

test('standard pity is independent; both guarantees display a true 100% next rate', () => {
    const fresh = freshPityState(renewal);
    assert.equal(nextSixRate(fresh, renewal, 'renewal', 79), 100);
    assert.equal(nextSixRate({ ...fresh, drawsWithoutFeatured6: 119 }, renewal, 'renewal', 0), 100);
    assert.equal(nextSixRate(freshPityState(standard), standard, 'standard', 79), 0.8);
    const batch = simulateBatch(1, standard, { ...freshPityState(standard), drawsWithoutSix: 79 }, 'standard', 68);
    assert.equal(batch.shared, 68);
    assert.equal(batch.records[0].star, 6);
});

test('restored counters reject malformed values without rearming a claimed guarantee', () => {
    const restored = restorePity({ drawsWithoutFive: -1, drawsWithoutSix: '71',
        drawsSinceTokenCounterStart: 240, featured6CounterActive: false, tokensObtained: 2 }, renewal);
    assert.deepEqual(restored, { ...freshPityState(renewal), featured6CounterActive: false, tokensObtained: 2 });
});

test('history export retains banner, token and old unknown rows with spreadsheet-safe quoting', () => {
    const csv = historyCSV([
        { drawNumber: 240, poolTitle: '活動,"A"', result: 'B', star: 4, tokenObtained: true, tokenUnit: 'A', tokenIndex: 1 },
        { result: '=1+2', star: 5 }
    ]);
    assert.equal(csv.charCodeAt(0), 0xFEFF);
    const rows = csv.split('\r\n');
    assert.equal(rows.length, 3);
    assert.equal(rows[1], '"240","活動,""A""","4","B","A","1"');
    assert.equal(rows[2], '"","舊紀錄","5","\'=1+2","",""');
});

const { parseBulletin, bannerStatus, visiblePity } = require('../app.js');
test('announced banners use the exact roster, not historical extras', () => {
    const snapshot = parseBulletin(config.official);
    assert.ok(snapshot);
    const first = Object.values(pools)[0];
    assert.equal(first.event.source, snapshot.source);
    for (const event of snapshot.events) {
        const pool = pools[event.key];
        assert.equal(pool.kind, event.kind);
        assert.equal(pool.featured6, event.featured6);
        assert.deepEqual(pool.units[6], event.six);
        assert.ok(pool.units[4].length && pool.units[5].length);
        const pity = { ...freshPityState(pool), drawsWithoutFeatured6: 119 };
        assert.equal(simulateBatch(1, pool, pity, pool.key).records[0].result, event.featured6);
    }
});

test('banner windows use the whole final minute in UTC+8 and never imply a precise maintenance end', () => {
    const snapshot = { source: '0012', checkedAt: '2026-12-16T02:30:00Z' };
    const event = { source: '0012', startsAt: '2026-11-25T12:00:00+08:00', endsAt: '2026-12-16T11:59:00+08:00' };
    const status = (date) => bannerStatus({ kind: 'refactor', event }, snapshot, Date.parse(date));
    assert.equal(status('2026-12-16T03:59:59Z'), '公告檔期');
    assert.equal(status('2026-12-16T04:00:00Z'), '已結束');
    event.startsAt = '2026-12-16T12:00:00+08:00';
    event.endsAt = null;
    assert.equal(status('2026-12-16T03:59:59Z'), '預告');
    assert.equal(status('2026-12-16T04:00:00Z'), '至維護前');
    assert.equal(status('2026-12-18T04:00:00Z'), '待核對');
    assert.equal(status('2026-12-14T04:00:00Z'), '待核對');
    event.source = '0011';
    assert.equal(status('2026-12-16T04:00:00Z'), '過往公告');
});

test('a malformed bulletin does not become a playable current banner', () => {
    const snapshot = config.official;
    for (const changes of [{ schema: 2 }, { source: '../1234' }, { checkedAt: 'yesterday' },
        { events: [] }, { events: [...snapshot.events, ...snapshot.events] }]) {
        assert.equal(parseBulletin({ ...snapshot, ...changes }), null);
    }
    for (const changes of [{ six: [] }, { title: '' }, { key: 'constructor' },
        { startsAt: '2026-12-15' }, { estimatedStart: 'true' }, { featured6: '不存在' }]) {
        const events = snapshot.events.map((event, i) => i ? event : { ...event, ...changes });
        assert.equal(parseBulletin({ ...snapshot, events }), null);
    }
});

test('five and six star counters follow the category; the 120 and 240 milestones stay local', (t) => {
    t.mock.method(Math, 'random', () => 0.98);
    const saved = { ...freshPityState(renewal), drawsWithoutFive: 2, drawsWithoutSix: 7,
        drawsWithoutFeatured6: 40, drawsSinceTokenCounterStart: 64 };
    const groups = { chartered: { five: 9, six: 65 }, refactor: { five: 3, six: 79 } };
    const first = visiblePity(renewal, saved, groups);
    assert.equal(first.drawsWithoutFeatured6, 40);
    assert.equal(first.drawsSinceTokenCounterStart, 64);
    const batch = simulateBatch(1, renewal, first, renewal.key);
    assert.equal(batch.records[0].star, 5);
    assert.equal(batch.pity.drawsWithoutSix, 66);
    const other = visiblePity({ kind: 'refactor' }, saved, groups);
    assert.equal(other.drawsWithoutFive, 3);
    assert.equal(other.drawsWithoutSix, 79);
    assert.equal(visiblePity(standard, saved, groups), saved);
    assert.equal(saved.drawsWithoutFive, 2);
});


test('result art preloads the fixed roster, deduplicates aliases and never guesses unverified art', () => {
    const { resultPortraitPlan } = require('../app.js');
    const normal = resultPortraitPlan(standard);
    assert.equal(normal.length, 19);
    assert.equal(new Set(normal.map(x => x.url)).size, 19);
    assert.equal(normal.find(x => x.name === '螢石').url.split('/').at(-1), 'fluorite.5a8add29.png');
    assert.ok(resultPortraitPlan(renewal).some(x => x.name === '祀'));
    const plan = resultPortraitPlan({ units: { 6: ['庄方宜','莊方宜','未知幹員','https://example.com/x.png'], 5: ['佩麗卡','佩麗卡'] } });
    assert.deepEqual(plan.map(x => x.name).sort(), ['佩麗卡', '莊方宜'].sort());
    assert.ok(plan.every(x => x.url.startsWith('https://web-static.hg-cdn.com/')));
});

test('legacy v2 soft pity survives a new chartered or refactor notice independently', () => {
    const vm = require('node:vm');
    const sourceText = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const now = Date.parse('2026-12-23T06:00:00Z');
    const oldSave = { currentPool: 'renewal', totalDraws: 65,
        sharedSixPityNonStandard: 65,
        historyRecords: [null, { result: 'A', star: 4 }] };
    for (const kind of ['chartered', 'refactor']) {
        const upcoming = { ...config.official.events[0],
            key: 'tw-0000000000000001', source: '9999', kind,
            startsAt: '2026-12-23T12:00:00+08:00', endsAt: null };
        const archival = { ...upcoming, key: 'tw-0000000000000002',
            source: '8888', kind: 'refactor' };
        const fixture = { ...config, official: {
            schema: 1, source: '9999', checkedAt: new Date(now).toISOString(),
            events: [upcoming, archival] } };
        const context = vm.createContext({
            fixture, now,
            localStorage: { getItem: () => JSON.stringify(oldSave) }
        });
        vm.runInContext(sourceText, context);
        const actual = vm.runInContext(`(() => {
            normalizeConfig(fixture, now);
            initPoolState();
            currentPool = Object.keys(POOL_CONFIG)[0];
            els.skipLeverToggle = {};
            canPersist = true;
            loadState();
            const rate = key => {
                const pool = POOL_CONFIG[key];
                const pity = visiblePity(pool, poolPityState[key], sharedPity);
                return nextSixRate(pity, pool, key, pity.drawsWithoutSix);
            };
            return JSON.stringify({
                currentPool, totalDraws, historyRecords,
                rates: [rate(currentPool), rate('renewal'), rate('winterhunt'),
                    rate('tw-0000000000000002'), rate('standard')]
            });
        })()`, context);
        assert.deepEqual(JSON.parse(actual), {
            currentPool: upcoming.key, totalDraws: 65,
            historyRecords: [{ result: 'A', star: 4 }],
            rates: [kind === 'chartered' ? 5.8 : 0.8, 5.8, 5.8, 0.8, 0.8]
        });
    }
});
