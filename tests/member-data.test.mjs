import test from 'node:test';
import assert from 'node:assert/strict';
import {matchMembers} from '../site/member-data.mjs';
import {ballots} from '../site/analytics.mjs';

const rows = [{id:'t1',name:'Example',date:'2026-11-27',avg:50}];
const data = () => ({schema:1,revision:'r1',members:[{id:'m1',name:'Example member'}],ratings:[{memberId:'m1',tastingId:'t1',score:0}]});
test('static member snapshots retain existing ballot semantics including zero', () => {
  const sheet = matchMembers(data(),rows,'r1');
  assert.equal(ballots(sheet,0,rows)[0].mine,0);
  assert.equal(ballots(sheet,0,rows)[0].id,'t1');
});
test('different releases, duplicate ballots and unknown IDs fail explicitly', () => {
  assert.throws(()=>matchMembers(data(),rows,'r2'));
  const duplicate=data(); duplicate.ratings.push({...duplicate.ratings[0]});
  assert.throws(()=>matchMembers(duplicate,rows,'r1'));
  const missing=data(); missing.ratings[0].memberId='missing';
  assert.throws(()=>matchMembers(missing,rows,'r1'));
});
