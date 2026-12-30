import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classifyHkoSnapshot as classify, hkoStatusView, HKO_TTL} from '../cards/global-weather/shared/hko-status.mjs';
const now = Date.parse('2026-12-30T06:39:00Z');
const iso = age => new Date(now-age).toISOString();
const empty = {ok:true,status:'no-active-system',storms:[],errors:[],
  lastSuccessfulCheckAt:'2026-12-30T02:29:47.123456+00:00',sourceUpdatedAt:null,updatedAt:'2026-12-27T16:05:19.214298+00:00'};
const active = {...empty,status:'active',storms:[{id:'1',bulletinTime:iso(3600000)}]};
const cases = [
  ['pending',null,'pending'],
  ['unchanged verified empty despite old content',empty,'verified-empty'],
  ['verified active',active,'verified-active'],
  ['active but fresh check and stale bulletin',{...active,storms:[{bulletinTime:iso(HKO_TTL+1)}]},'stale'],
  ['one stale member among two',{...active,storms:[...active.storms,{bulletinTime:iso(HKO_TTL+1)}]},'stale'],
  ['failed retained active',{...active,ok:false,errors:['timeout']},'degraded'],
  ['failed retained empty',{...empty,ok:false,errors:['timeout']},'degraded'],
  ['errors despite success flag',{...empty,errors:['bad response']},'degraded'],
  ['empty/active disagreement',{...empty,status:'active'},'degraded'],
  ['active/empty disagreement',{...active,status:'no-active-system'},'degraded'],
  ['bad storms shape',{...empty,storms:null},'degraded'],
  ['missing errors',{...empty,errors:null},'degraded'],
  ['exact boundary',{...empty,lastSuccessfulCheckAt:iso(HKO_TTL)},'verified-empty'],
  ['over boundary',{...empty,lastSuccessfulCheckAt:iso(HKO_TTL+1)},'stale'],
  ['future check',{...empty,lastSuccessfulCheckAt:iso(-1)},'stale'],
  ['invalid check',{...empty,lastSuccessfulCheckAt:'bad'},'stale'],
  ['legacy without check',{...empty,lastSuccessfulCheckAt:undefined},'stale'],
  ['future bulletin',{...active,storms:[{bulletinTime:iso(-1)}]},'stale'],
  ['missing bulletin',{...active,storms:[{}]},'stale'],
  ['invalid bulletin',{...active,storms:[{bulletinTime:'not a date'}]},'stale']
];
for (const [name,data,expected] of cases) test(name,()=>assert.equal(classify(data,now),expected));
test('localized verified empty and checked timestamp',()=>{
  assert.match(hkoStatusView(empty,'zh-HK',now).label,/暫無活躍/);
  assert.match(hkoStatusView(empty,'zh-CN',now).label,/暂无活跃/);
  assert.match(hkoStatusView(empty,'en',now).label,/no active/);
  assert.match(hkoStatusView(empty,'en',now).detail,/10:29 HKT/);
  assert.doesNotMatch(hkoStatusView(empty,'en',now).detail,/bulletin/);
});
test('failed retained and stale are never confirmed empty',()=>{
  assert.match(hkoStatusView({...active,ok:false},'en',now).label,/Last-known/);
  assert.match(hkoStatusView({...empty,ok:false},'zh-HK',now).label,/未能確認/);
  assert.doesNotMatch(hkoStatusView({...empty,lastSuccessfulCheckAt:iso(HKO_TTL+1)},'en',now).label,/no active/);
  assert.match(hkoStatusView(active,'en',now).detail,/Last successful check:.*Oldest bulletin:/);
});
