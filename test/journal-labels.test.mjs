import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingLabel} from '../journal-labels.mjs';
test('journal status labels preserve an explicit safe hold for unrecognized states',()=>{
 for(const [status,label] of Object.entries({local:'端末保存済・配信待ち',pending:'GAS受理・本反映待ち',conflict:'競合・下書き保留',committed:'配信済・確認中'}))assert.equal(pendingLabel(status),label);
 for(const status of ['unknown','toString',null,undefined])assert.equal(pendingLabel(status),'下書き保留');
});
