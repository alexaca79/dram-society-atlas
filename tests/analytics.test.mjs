import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ballots, byYear, distilleryRanks, isoDate, matchSheet, productSearchText, profileCounts, scoreBins, scoreSummary, selection, splitCSV, suggestions, topQuarter} from '../site/analytics.mjs';

test('CSV preserves quoted punctuation, multiline notes and blank final cells',()=>{
  assert.deepEqual(splitCSV('\uFEFF"a,b","a""b\r\nc",\r\n'),[['a,b','a"b\r\nc','']]);
  assert.throws(()=>splitCSV('"dangling'));
});
test('clean display names retain original worksheet matching',()=>{
  const tastings=[{name:'Ardbeg Wee Beastie',sourceLabel:'Arbeg Wee Beastie',date:'2026-07-25'}];
  const sheet=matchSheet('WHISKY,DATE,STD DEV,First\nArbeg Wee Beastie,7/25/2026,,88',tastings);
  assert.equal(sheet.newer,0);
  assert.equal(ballots(sheet,0,tastings)[0].mine,88);
});
test('product search includes bottlers, brands, original labels and contributors',()=>{
  const row={name:'Clean',sourceLabel:'Typo',brand:'Range',bottler:'Independent',bottledFor:'Club',distilleries:['One','Two']};
  assert.equal(productSearchText(row),'clean typo one two range independent club');
});
test('mixed day/month conventions match the Python importer',()=>{
  assert.equal(isoDate('9/7/2020'),'2020-07-09');
  assert.equal(isoDate('09/05/2025'),'2025-09-05');
  assert.equal(isoDate('28/11/2025'),'2025-11-28');
});
test('use name/date occurrence not row offset; ignore placeholders and never count blanks or DNR as zero',()=>{
  const tastings=[{name:'Repeat',date:'2025-09-05'},{name:'Repeat',date:'2025-09-05'}];
  const text='WHISKY,DATE,STD DEV,First,Second\nNew,1/30/2026,,100,99\nRepeat,09/05/2025,,0,DNR\nRepeat,09/05/2025,,,80\nPERSONAL AVERAGE,,,,';
  const sheet=matchSheet(text,tastings);
  assert.equal(sheet.newer,1);
  assert.deepEqual(ballots(sheet,0,tastings).map(r=>[r.index,r.mine]),[[0,0]]);
  assert.deepEqual(ballots(sheet,1,tastings).map(r=>[r.index,r.mine]),[[1,80]]);
  assert.throws(()=>matchSheet('<html>login</html>',tastings));
});
test('favourites include cutoff ties; flavour denominator excludes unknowns',()=>{
  const rows=[99,95,95,82,72,61,51,43].map((mine,i)=>({mine,profile:i===0?{}:{Oak:['oak'],Sweet:['honey']}}));
  const group=topQuarter(rows);
  assert.equal(group.length,3);
  assert.deepEqual(profileCounts(group,['Oak','Smoke','Sweet']),{total:2,counts:[2,0,2]});
  assert.deepEqual(topQuarter([]),[]);
});
test('filter on number of tastings before ranking a member’s distillery averages',()=>{
  const ranks=distilleryRanks([{distillery:'One',mine:100},{distillery:null,mine:99},
    {distillery:'Two',mine:70},{distillery:'Two',mine:80}],2);
  assert.deepEqual(ranks.map(r=>[r.name,r.count,r.mean]),[['Two',2,75]]);
});

test('dials are per-tasting, ignore missing scores and retain actual zeros',()=>{
  assert.deepEqual(scoreSummary([{avg:0,votes:1},{avg:null},{avg:90,votes:20}],'avg'),{count:2,mean:45,median:45,high:90});
  assert.deepEqual(scoreSummary([],'mine'),{count:0,mean:null,median:null,high:null});
  assert.equal(scoreSummary([{mine:10},{mine:75},{mine:90}],'mine').median,75);
});
test('chart controls intersect; bin drill-down preserves decimal boundaries and 100',()=>{
  const rows=[79.99,80,100,null].map((avg,i)=>({name:'Flight '+i,avg,mine:42,date:'2025-11-07',origin:'Islay',votes:5,distillery:'A',profile:{Oak:['oak']}}));
  const f={low:0,high:100,votes:5,year:'2025',origin:'Islay',distillery:'A',family:'Oak',query:'flight',band:'7'};
  assert.deepEqual(selection(rows,'avg',f).map(r=>r.avg),[79.99]);
  assert.deepEqual(selection(rows,'avg',{...f,band:'9'}).map(r=>r.avg),[100]);
  assert.equal(selection(rows,'mine',{...f,band:'4',votes:6}).length,0);
  assert.equal(scoreBins(rows,'avg').reduce((a,b)=>a+b),3);
  assert.equal(scoreBins(rows,'mine')[4],4);
});
test('tasting year range is inclusive and can isolate one year',()=>{
  const rows=['2012-09-27','2020-11-07','2026-06-26'].map((date,index)=>({
    name:`Flight ${index}`,avg:80,mine:70,date,origin:'Islay',votes:5,distillery:'A',profile:{},blind:index===2
  }));
  const filters={low:0,high:100,votes:0,year:'',yearLow:2020,yearHigh:2026,origin:'',distillery:'',family:'',blind:'',query:'',band:''};
  assert.deepEqual(selection(rows,'avg',filters).map(r=>r.date.slice(0,4)),['2020','2026']);
  assert.deepEqual(selection(rows,'avg',{...filters,yearLow:2020,yearHigh:2020}).map(r=>r.date.slice(0,4)),['2020']);
  assert.deepEqual(selection(rows,'avg',{...filters,blind:'true'}).map(r=>r.date.slice(0,4)),['2026']);
  assert.deepEqual(selection(rows,'avg',{...filters,blind:'false'}).map(r=>r.date.slice(0,4)),['2020']);
});
test('exact whisky focus keeps repeat tastings and excludes partial name matches',()=>{
  const rows=['Ardbeg 10','Ardbeg 10','Ardbeg 10 (committee release)'].map((name,i)=>({
    name,avg:80+i,mine:70,date:`2025-01-0${i+1}`,origin:'Islay',votes:5,distillery:'Ardbeg',profile:{}
  }));
  const f={low:0,high:100,votes:0,year:'',origin:'',distillery:'',family:'',query:'',band:'',whisky:'Ardbeg 10'};
  assert.equal(selection(rows,'avg',f).length,2);
});
test('annual means use the chosen score and retain sample size',()=>{
  const rows=[{date:'2025-01-03',mine:80},{date:'2012-09-27',mine:55},{date:'2025-02-28',mine:90}];
  assert.deepEqual(byYear(rows,'mine').map(p=>[p.year,p.mean,p.count]),[['2012',55,1],['2025',85,2]]);
});
test('recommendations explain overlap, deduplicate expressions, and exclude all personally rated names',()=>{
  const make=(name,f,avg)=>({name,profile:Object.fromEntries(f.map(k=>[k,[k]])),avg,votes:5});
  const seed=make('Anchor',['Oak','Sweet'],85), known=make('Already rated',['Oak','Sweet'],100);
  const exact=make('Perfect',['Oak','Sweet'],80), variant=make('PERFECT',['Oak','Sweet'],84), partial=make('Partial',['Oak','Smoke'],95);
  const rows=[seed,known,exact,variant,partial,make('No notes',[],98),make('No score',['Oak'],null)];
  const matches=suggestions(rows,[seed],[known]);
  assert.deepEqual(matches.map(m=>m.r.name),['PERFECT','Partial']);
  assert.equal(matches[0].similarity,1);
  assert.deepEqual(matches[1].shared,['Oak']);
  assert.equal(matches[1].similarity,1/3);
  assert.deepEqual(suggestions(rows,[],[]),[]);
});
