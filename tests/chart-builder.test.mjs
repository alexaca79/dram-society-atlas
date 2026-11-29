import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildChart,chartValues,chartVariables} from '../site/chart-builder.mjs';

const rows=[
  {name:'Repeat',date:'2025-01-03',avg:0,votes:0,distillery:'A',origin:'Islay',profile:{Oak:['oak','honey'],Sweet:['honey']}},
  {name:'Repeat',date:'2024-01-03',avg:80,votes:10,distillery:'A',origin:'Islay',profile:{Oak:['oak']}},
  {name:'Other',date:'2025-02-03',avg:100,votes:20,distillery:null,origin:'',profile:{}},
  {name:'Unscored',date:'2025-02-03',avg:null,votes:0,distillery:'B',origin:'Canada',profile:{}}
];
test('scatter keeps zeros and omits only missing values; whisky focus includes repeat pours',()=>{
  const result=buildChart(rows,{type:'scatter',x:'votes',y:'avg',whisky:'Repeat'});
  assert.deepEqual(result.points.map(p=>[p.x,p.y]),[[0,0],[10,80]]);
  assert.equal(result.total,2);
  assert.equal(buildChart(rows,{}).skipped,1);
  assert.equal(buildChart(rows,{whisky:'No match'}).points.length,0);
});
test('group summaries are per tasting, not vote weighted, with counts and minimums',()=>{
  const c={type:'bar',x:'name',y:'avg'};
  const result=buildChart(rows,c);
  assert.equal(result.points.find(p=>p.label==='Repeat').y,40);
  assert.equal(result.skipped,1);
  assert.deepEqual(buildChart(rows,{...c,minimum:2}).points.map(p=>[p.label,p.y,p.count]),[['Repeat',40,2]]);
  assert.equal(buildChart(rows,{...c,aggregate:'sum'}).points.find(p=>p.label==='Repeat').y,80);
  assert.equal(buildChart(rows,{...c,aggregate:'median'}).points.find(p=>p.label==='Repeat').y,40);
  assert.equal(buildChart(rows,{...c,y:'count'}).points.reduce((n,p)=>n+p.y,0),4);
});
test('family and descriptor groups overlap without duplicating a tasting within a group',()=>{
  assert.deepEqual(chartValues(rows[0],'descriptor'),['oak','honey']);
  const result=buildChart(rows,{type:'bar',x:'descriptor',y:'count'});
  assert.equal(result.points.find(p=>p.label==='honey').count,1);
  assert.equal(result.points.find(p=>p.label==='oak').count,2);
  assert.equal(result.skipped,2);
  assert.equal(chartValues(rows[2],'distillery')[0],'Unassigned');
});
test('date and year lines are chronological regardless of bar sorting; limits are explicit',()=>{
  const result=buildChart(rows,{type:'line',x:'date',y:'avg',limit:1});
  assert.deepEqual(result.points.map(p=>new Date(p.x).toISOString().slice(0,10)),['2024-01-03','2025-01-03','2025-02-03']);
  const limited=buildChart(rows,{type:'bar',x:'name',y:'count',limit:1});
  assert.equal(limited.points.length,1);
  assert.equal(limited.hidden,2);
});
test('histograms count every finite observation once, including max boundary and constant values',()=>{
  const result=buildChart(rows,{type:'histogram',x:'avg',bins:5});
  assert.deepEqual(result.points.map(p=>p.y),[1,0,0,0,2]);
  assert.equal(result.points.at(-1).end,100);
  assert.equal(result.skipped,1);
  const constant=buildChart([rows[0],rows[3]],{type:'histogram',x:'votes'});
  assert.equal(constant.points.length,1);
  assert.equal(constant.points[0].y,2);
  assert.equal(buildChart([rows[3]],{type:'histogram',x:'avg'}).points.length,0);
});
test('all recorded axis variables work with appropriate chart types',()=>{
  for (const v of chartVariables) {
    assert.ok(buildChart(rows,{type:'bar',x:v.key,y:'count'}).points.length);
    if (v.numeric) assert.ok(buildChart(rows,{type:'scatter',x:v.key,y:'avg'}).points.length);
  }
  assert.throws(()=>buildChart(rows,{type:'scatter',x:'name'}),/numeric/);
  assert.throws(()=>buildChart(rows,{type:'line',x:'family'}),/numeric or date/);
  assert.throws(()=>buildChart(rows,{type:'histogram',x:'source'}),/numeric/);
  assert.throws(()=>buildChart(rows,{limit:0}),/positive/);
});
