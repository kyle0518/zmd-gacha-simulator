'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const live = require('../live-bulletins.js'), app=require('../app.js');
const base={source:'0100', title:'舊池',version:'舊版本',kind:'chartered',edition:0,featured6:'舊人',
    six:['舊人','餘燼','黎風','艾爾黛拉','別禮','駿衛'], startsAt:'2025-01-01T12:00:00+08:00',endsAt:null,estimatedStart:true};
const entry={cid:'0101',sticky:false,tab:'notices',title:'「測試季」版本更新說明',displayTime:120};
const info=(title,kind,unit) => '「'+title+'」'+kind+'尋訪';
function article(opts={}) {
    const make=(title,type,unit)=>{
        const label=info(title,type)+(type==='重構'?'#1':'');
        return '<p>'+label+' · 開放時間：「測試季」版本更新後 ～ 版本更新維護前</p>'+
        '<p>· 尋訪說明：'+label+'中，6星幹員【'+unit+'】獲得機率提升。 '+label+'中，全部可能出現的6星幹員包括：'+[unit,...base.six.slice(1)].join('/')+'。</p>';
    };
    return {...entry,...opts,data:'<p>Asia伺服器：2026/12/01 07:00 ~ 2026/12/01 12:00 (UTC+8)</p>'+
        '<img src="https://invalid.invalid/ignored.jpg">'+make('新池','特許','新人')+make('復刻','重構','未知幹員')};
}
const rates={cid:'2664',data:['특별허가','재구축','기초'].map(k=>{
    const n='「'+k+'헤드헌팅」에서';
    return '<p>'+n+'6성오퍼레이터를획득할기본확률은 0.8000% 최대80회 '+n+'5성오퍼레이터를획득할기본확률은 8.0000% '+
        n+'4성오퍼레이터를획득할기본확률은 91.2000% 최대10회 연속65회 5.0000%씩증가 50.0000% 120회 240회</p>';
}).join('')};
const data={list:[entry],current:1,total:1,pageSize:9};
const fake=(fn=(path)=>path.endsWith('2664')?rates:path.endsWith('0101')?article():data,calls=[]) =>
    async (u,o)=>{calls.push([new URL(u),o]); return Response.json({code:0,data:fn(new URL(u).pathname,new URL(u))});};
async function shipped(){return {schema:1,source:base.source,checkedAt:'2025-01-01T12:00:00Z',events:[{...base,key:await live.eventKey(base)}]};}
function store(){const m=new Map();return {getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v),m};}
test('new chartered/refactor pools appear without art, previous keys remain, use credential-free official requests only',async()=>{
 const b=await shipped(), s=store(), calls=[];s.setItem('zmd-gacha-simulator:v2','unchanged');
 const r=await live.refresh(b,app.parseBulletin,s,fake(undefined,calls));assert.equal(r.live,true);assert.equal(r.snapshot.source,'0101');
 assert.equal(r.snapshot.events.length,3);assert.deepEqual(r.snapshot.events.at(-1),b.events[0]);
 assert.equal(r.snapshot.events.find(e=>e.kind==='refactor').featured6,'未知幹員');
 assert.equal(s.getItem('zmd-gacha-simulator:v2'),'unchanged');assert.equal(calls.length,3);
 for(const [u,o] of calls){assert.equal(u.origin,'https://web-news.gryphline.com');assert.ok(u.pathname.startsWith('/api/bulletin'));
    assert.equal(o.credentials,'omit');assert.equal(o.referrerPolicy,'no-referrer');assert.equal(o.mode,'cors');assert.equal(o.redirect,'error');assert.equal(o.method,'GET');}
 const retry=await live.refresh(b,app.parseBulletin,s,async()=>{throw Error('offline');});
 assert.equal(retry.live,false);assert.deepEqual(retry.snapshot,r.snapshot);
});
test('version/date/roster/changed odds mismatches cannot replace cached verified data',async()=>{
 const b=await shipped();const s=store();const good=await live.refresh(b,app.parseBulletin,s,fake());const saved=s.getItem(live.CACHE);
 for(const [path, mutate] of [['0101',a=>({...a,title:'錯的版本'})],['0101',a=>({...a,data:a.data.replaceAll('12/01','02/31')})],
    ['0101',a=>({...a,data:a.data.replace('黎風','錯誤')})],['2664',a=>({...a,data:a.data.replace('0.8000%','0.9000%')})]]) {
    const r=await live.refresh(b,app.parseBulletin,s,fake(p=>{
       const a=p.endsWith('2664')?rates:p.endsWith('0101')?article():data;return p.endsWith(path)?mutate(a):a;}));
    assert.equal(r.live,false);assert.deepEqual(r.snapshot,good.snapshot);assert.equal(s.getItem(live.CACHE),saved);
 }
});
test('new deployments may not erase saved history, rollback or silently drop an event in an unchanged season',async()=>{
 const b=await shipped(),good=(await live.refresh(b,app.parseBulletin,store(),fake())).snapshot;
 assert.throws(()=>live.merge(b,good));assert.throws(()=>live.merge({...good,events:[good.events[0]]},good));
 const re=good.events.find(e=>e.kind==='refactor');assert.equal(re.key,await live.eventKey({...re,edition:2,source:'0102'}));
});
test('newest dated version wins over older sticky bulletin; unknown type or malformed feed falls back',async()=>{
 const b=await shipped(),calls=[];let list=0;
 const remote=fake((p,u)=>{
    if(p.endsWith('2664'))return rates;if(p.endsWith('0101'))return article();
    list++; if(u.searchParams.get('page')==='1')return {current:1,pageSize:9,total:10,list:[{...entry,cid:'0001',sticky:true,displayTime:8},...Array.from({length:8},()=>({...entry,title:'其他公告',displayTime:150}))]};
    return {current:2,pageSize:9,total:10,list:[entry]};
 },calls);
 assert.equal((await live.refresh(b,app.parseBulletin,store(),remote)).snapshot.source,'0101');assert.equal(list,2);
 const r=await live.refresh(b,app.parseBulletin,store(),async()=>new Response('<html>wrong</html>'));
 assert.deepEqual(r,{snapshot:b,live:false});
});
test('fallback save preserves an absent event, both pity groups and draw history; next online load restores the event',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const source=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
 const b=await shipped(), s=store(), update=await live.refresh(b,app.parseBulletin,s,fake());
 const event=update.snapshot.events.find(e=>e.kind==='refactor');assert.equal(app.artForPool(event),null);
 const state={currentPool:event.key,bulletinSource:event.source,totalDraws:71,
     poolPityState:{[event.key]:{drawsWithoutFeatured6:54, tokensObtained:1}},
     sharedPity:{chartered:{six:65,five:5},refactor:{six:6,five:3}},
     historyRecords:[{result:'新人',star:6}]};
 const save='zmd-gacha-simulator:v2'; s.setItem(save,JSON.stringify(state));
 for (const official of [b,update.snapshot]) {
     const ctx=vm.createContext({localStorage:s,config:{...require('../config.json'),official},key:event.key});
     vm.runInContext(source,ctx);
     vm.runInContext('els.skipLeverToggle={}; canPersist=true; normalizeConfig(config); initPoolState(); currentPool=Object.keys(POOL_CONFIG)[0]; loadState(); saveState()',ctx);
     const updated=JSON.parse(s.getItem(save));
     assert.equal(updated.poolPityState[event.key].drawsWithoutFeatured6,54);
     assert.equal(updated.poolPityState[event.key].tokensObtained,1);
     assert.deepEqual(updated.sharedPity,state.sharedPity);assert.deepEqual(updated.historyRecords,state.historyRecords);
     assert.equal(updated.totalDraws,71);
     if(official===update.snapshot)assert.equal(vm.runInContext('poolPityState[key].drawsWithoutFeatured6',ctx),54);
 }
});
