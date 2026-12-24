/* Official public news only. Never upload draws, identifiers, referrers, or credentials. */
'use strict';
const LiveBulletins = (() => {
    const HOST = 'https://web-news.gryphline.com/api/bulletin';
    const CODE = 'arknights_endfield_official', CACHE = 'zmd:verified-official-bulletins:v1';
    const ID = /^[0-9]{4,10}$/, UNIT = /^[\u3400-\u9fffA-Za-z0-9·・]{1,20}$/u;
    const NAME = '[\\u3400-\\u9fffA-Za-z0-9·・，、！？：｡。－—… 〜～]{1,48}';
    const VERSION = new RegExp('^「(' + NAME + ')」版本更新說明$', 'u');
    const LABEL = '「(' + NAME + ')」(特許|重構)尋訪(?:#([1-9][0-9]?))?';
    const ROSTER = '全部可能出現的6星幹員包括';
    const BASE = ['餘燼', '黎風', '艾爾黛拉', '別禮', '駿衛'];
    const TIME = '[0-9]{4}/[0-9]{2}/[0-9]{2} [0-9]{2}:[0-9]{2}';
    const day = 86400000;
    function requireOk(condition) { if (!condition) throw Error('Unverified official bulletin'); }
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    function textOnly(html) {
        // No live DOM/innerHTML/eval, even in an inert/hidden document. Ignore all media URLs.
        requireOk(typeof html === 'string' && html.length > 0 && html.length < 750000);
        requireOk(!/<\s*(?:script|style|noscript|template|iframe)\b/i.test(html));
        return html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<\/?[A-Za-z][^<>]{0,4096}>/g, ' ')
            .replace(/&(amp|quot|apos|lt|gt|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, key) => {
                if (key[0] !== '#') return ({amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' '})[key.toLowerCase()];
                const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2),16) : Number(key.slice(1));
                return n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd';
            }).replace(/\s+/gu, ' ').trim();
    }
    function asia(time) {
        const local = time.replaceAll('/', '-').replace(' ', 'T') + ':00';
        const date = local + '+08:00', value = Date.parse(date);
        requireOk(Number.isFinite(value) && new Date(value + 8*3600000).toISOString().slice(0,19) === local);
        return date;
    }
    function explicitTime(value) {
        const m = new RegExp('^(' + TIME + ')[（(]伺服器時間[）)]$').exec(value); requireOk(m); return asia(m[1]);
    }
    async function eventKey(e) {
        const fields = [e.kind, e.title, e.featured6];
        if (e.kind === 'chartered') fields.push(e.source, e.startsAt);
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fields.join('|')));
        return 'tw-' + Array.from(new Uint8Array(hash).slice(0,8), v => v.toString(16).padStart(2,'0')).join('');
    }
    async function parseVersion(article, entry) {
        requireOk(article?.cid === entry.cid && ID.test(article.cid) && article.tab === 'notices' && article.title === entry.title);
        const version = VERSION.exec(article.title)?.[1]; requireOk(version);
        const text = textOnly(article.data);
        const times = [...text.matchAll(new RegExp('Asia伺服器[：:]\\s*('+TIME+')\\s*[~～]\\s*('+TIME+')\\s*[(（]UTC\\+8[)）]','g'))];
        requireOk(times.length === 1);
        const [maint, release] = times[0].slice(1).map(asia);
        requireOk(release > maint && Date.parse(release)-Date.parse(maint) <= day);
        const prefix = LABEL+'(?:開放)?\\s*·\\s*開放時間';
        const sections = [...text.matchAll(new RegExp(prefix+'[：:]\\s*(.*?)\\s*·\\s*尋訪說明[：:]','gu'))];
        requireOk(sections.length && sections.length <= 64 && sections.length === [...text.matchAll(new RegExp(prefix,'gu'))].length &&
            sections.length === text.split(ROSTER).length-1);
        const events = [];
        for (const m of sections) {
            const [,title,type,edition,window] = m;
            const label = esc('「'+title+'」'+type+'尋訪'+(edition ? '#'+edition : ''));
            const details = new RegExp('^'+label+'中，6星幹員【([^】]+)】獲得機率提升。\\s*'+label+'中，'+ROSTER+'[：:]([^。]+)。','u')
                .exec(text.slice(m.index+m[0].length).trimStart()); requireOk(details);
            const featured6 = details[1], six = details[2].split('/');
            requireOk(six.length >= 6 && six.length <= 12 && new Set(six).size === six.length &&
                six.every(x => UNIT.test(x) && !Object.hasOwn(Object.prototype,x)) && six.includes(featured6) && !BASE.includes(featured6) && BASE.every(v=>six.includes(v)));
            const w = window.trim().split(/\s*[~～]\s*/u); requireOk(w.length === 2);
            const estimatedStart = w[0] === '「'+version+'」版本更新後';
            const startsAt = estimatedStart ? release : explicitTime(w[0]);
            const endsAt = w[1] === '版本更新維護前' ? null : explicitTime(w[1]);
            requireOk(startsAt >= release && Date.parse(startsAt)-Date.parse(release) <= 120*day &&
                (endsAt === null || endsAt > startsAt && Date.parse(endsAt)-Date.parse(startsAt) <= 120*day));
            const event = {source:article.cid,version,title,kind:type==='特許'?'chartered':'refactor',edition:Number(edition||0),
                featured6,six,startsAt,estimatedStart,endsAt};
            event.key = await eventKey(event); events.push(event);
        }
        requireOk(events.some(e=>e.kind==='chartered') && new Set(events.map(e=>e.key)).size === events.length);
        return events;
    }
    function verifyRates(article) {
        requireOk(article?.cid === '2664');
        const text = textOnly(article.data).replace(/\s+/gu,'');
        const sectionStart = /「(?:특별허가|재구축|기초)헤드헌팅」에서6성오퍼레이터를획득할기본확률은/u;
        for (const kind of ['특별허가','재구축','기초']) {
            const name='「'+kind+'헤드헌팅」', marker=name+'에서6성오퍼레이터를획득할기본확률은';
            const i=text.indexOf(marker); requireOk(i>=0);
            const section=text.slice(i+marker.length).split(sectionStart,1)[0].slice(0,2350);
            requireOk(section.startsWith('0.8000%') && section.slice(0,400).includes('최대80회') &&
                [name+'에서5성오퍼레이터를획득할기본확률은8.0000%', name+'에서4성오퍼레이터를획득할기본확률은91.2000%',
                 '최대10회','연속65회','5.0000%씩증가'].every(v=>section.includes(v)));
            if (kind !== '기초') for (const v of ['50.0000%','120회','240회'])
                requireOk(new RegExp('(?:^|[^0-9.])'+esc(v),'u').test(section));
        }
    }
    function seasonStart(s) {
        return s.events.filter(e=>e.source===s.source).map(e=>e.startsAt).sort()[0];
    }
    function merge(current, history) {
        if (!history) return current;
        const first=seasonStart(current), rows=new Map(history.events.map(e=>[e.key,e]));
        const fresh=new Set(current.events.filter(e=>e.source===current.source).map(e=>e.key));
        for (const e of history.events)
            requireOk(e.source === current.source ? fresh.has(e.key) : e.startsAt < first || current.events.some(x=>x.key===e.key && x.startsAt>=e.startsAt));
        for (const e of current.events) {
            const prior=rows.get(e.key);
            if (!prior || e.startsAt>=prior.startsAt) rows.set(e.key,e);
        }
        requireOk(rows.size<=256);
        return {...current,events:[...rows.values()].sort((a,b)=>b.startsAt.localeCompare(a.startsAt))};
    }
    async function read(url,fetcher,signal) {
        const res=await fetcher(url,{method:'GET',mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',
            redirect:'error',signal});
        requireOk(res.ok && /^application\/json\b/i.test(res.headers.get('content-type')||'') &&
            Number(res.headers.get('content-length')||0)<=2_000_000);
        const reader=res.body.getReader(), chunks=[]; let length=0;
        for (;;) {
            const {value,done}=await reader.read(); if(done) break;
            length+=value.byteLength; if(length>2_000_000){await reader.cancel(); requireOk(false);} chunks.push(value);
        }
        const bytes=new Uint8Array(length); let offset=0;
        for (const chunk of chunks) {bytes.set(chunk,offset); offset+=chunk.length;}
        const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        requireOk(body.code===0 && body.data); return body.data;
    }
    function url(cid,lang,page) {
        const u=new URL(HOST+(cid?'/'+cid:''));
        u.searchParams.set('lang',lang); u.searchParams.set('code',CODE);
        if (!cid) {u.searchParams.set('page',String(page));u.searchParams.set('pageSize','9');}
        return u.href;
    }
    async function latest(fetcher,signal) {
        const hits=new Map();
        for(let page=1;page<=4;page++) {
            const d=await read(url('', 'zh-tw',page),fetcher,signal);
            requireOk(d.current===page && d.pageSize===9 && Number.isSafeInteger(d.total) && d.total>=0 &&
                Array.isArray(d.list) && d.list.length<=9 && d.list.length>0);
            for(const e of d.list) {
                requireOk(Number.isSafeInteger(e.displayTime) && typeof e.sticky==='boolean');
                if(e.tab==='notices' && typeof e.title==='string' && VERSION.test(e.title)) {
                    requireOk(typeof e.cid==='string' && ID.test(e.cid)); hits.set(e.cid,e);
                }
            }
            const sorted=[...hits.values()].sort((a,b)=>b.displayTime-a.displayTime);
            // Sticky rows can predate newer ordinary rows. Stop only once the ordinary page reaches the winning date.
            if(sorted.length && (page*9>=d.total || d.list.some(e=>!e.sticky && e.displayTime<sorted[0].displayTime))) {
                requireOk(!sorted[1] || sorted[0].displayTime>sorted[1].displayTime);
                return sorted[0];
            }
        }
        throw Error('Cannot confirm latest version');
    }
    function lastVerified(shipped,validate,storage,now=Date.now) {
        let fallback=shipped;
        try {
            const raw=storage?.getItem(CACHE);
            if (raw && raw.length<=600000) {
                const c=validate(JSON.parse(raw));
                if (c && Date.parse(c.checkedAt)<=now()+600000) {
                    if (seasonStart(c)>seasonStart(shipped) || c.source===shipped.source && Date.parse(c.checkedAt)>=Date.parse(shipped.checkedAt))
                        fallback=merge(c,shipped);
                    else fallback=merge(shipped,c);
                }
            }
        } catch { /* unreadable cache never takes precedence */ }
        return fallback;
    }
    async function refresh(shipped,validate,storage,fetcher=fetch,timeout=45000,now=Date.now) {
        const fallback=lastVerified(shipped,validate,storage,now);
        const ctl=new AbortController(), stop=setTimeout(()=>ctl.abort(),timeout);
        try {
            const entry=await latest(fetcher,ctl.signal);
            const [a,r]=await Promise.all([read(url(entry.cid,'zh-tw'),fetcher,ctl.signal),read(url('2664','ko-kr'),fetcher,ctl.signal)]);
            verifyRates(r);
            const snapshot=merge({schema:1,source:a.cid,checkedAt:new Date(now()).toISOString(),
                events:await parseVersion(a,entry)}, lastVerified(fallback,validate,storage,now));
            requireOk(validate(snapshot));
            try {storage?.setItem(CACHE,JSON.stringify(snapshot));} catch { /* browser storage is optional */ }
            return {snapshot,live:true};
        } catch { return {snapshot:fallback,live:false}; }
        finally {clearTimeout(stop);ctl.abort();}
    }
    return {refresh,lastVerified,eventKey,parseVersion,verifyRates,merge,CACHE};
})();
if (typeof module !== 'undefined' && module.exports) module.exports=LiveBulletins;
