import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareRows,gap,historicalCoverage,meetingRecap,rankedSlice,ratingsCSV} from '../site/insights.mjs';

const row=(mine,avg,overrides={})=>({name:'Pour',date:'2020-06-02',votes:3,profile:{},mine,avg,...overrides});
test('flight size is unrestricted; means ignore missing scores and retain zero and ties',()=>{
  const rows=[row(0,0),row(88,80,{votes:20}),row(91,80),row(50,null),row(60,40),row(90,95,{date:'2021-01-01'})];
  const recap=meetingRecap(rows,'2020-06-02');
  assert.deepEqual([recap.pours.length,recap.scored,recap.mean,recap.votes,recap.leaders.length],[5,4,50,32,2]);
  assert.equal(meetingRecap(rows,'2021-01-01').pours.length,1);
  assert.equal(meetingRecap([row(0,null)],'2020-06-02').mean,null);
});
test('coverage partitions every tasting including unscored records',()=>{
  const p={Sweet:['honey']};
  const result=historicalCoverage([row(70,80,{profile:p}),row(89,null),row(90,95,{profile:p,sourceKind:'Retailer'}),row(91,90,{date:'2022-01-01',profile:p,source:'https://example.org'})]);
  assert.deepEqual(result.map(y=>[y.year,y.total,y.Missing,y['Club notes'],y.Retailer,y.Producer]),[['2020',3,1,1,1,0],['2022',1,0,0,0,1]]);
  const researched=historicalCoverage([row(70,80,{profile:p,source:'https://example.org',sourceKind:'Verified research'})]);
  assert.deepEqual([researched[0]['Verified research'],researched[0].Missing],[1,0]);
});
test('top and bottom groups include cutoff ties independently of ordering',()=>{
  const rows=[70,95,60,95,60,80,70,95].map(n=>row(n,84));
  assert.deepEqual(rankedSlice(rows,'mine','top').map(r=>r.mine),[95,95,95]);
  assert.deepEqual(rankedSlice(rows,'mine','bottom').map(r=>r.mine),[60,60]);
  assert.equal(rankedSlice(rows,'mine','top10').length,8);
});
test('comparison sorts retain unpaired ratings at the end and calculate signed gaps',()=>{
  const rows=[row(95,null),row(85,89),row(95,85),row(88,88)];
  assert.deepEqual(compareRows(rows,'mine','below').map(gap),[-4,0,10,null]);
  assert.deepEqual(compareRows(rows,'mine','above').map(gap),[10,0,-4,null]);
});
test('download is a standalone CSV of the selected records without other ballots',()=>{
  const text=ratingsCSV([row(0,85,{name:'=Example, "Batch 2"'})]);
  assert.equal(text.split('\r\n').length,2);
  assert.match(text,/"'=Example, ""Batch 2"""/);
  assert.match(text,/"No","unflagged",0,85,-85,/);
  assert.match(text,/"Blind","Blind basis"/);
});
