import {test} from 'node:test';import assert from 'node:assert/strict';import {clockRatio} from './drift.mjs';
test('bounded correction direction and equilibrium',()=>{assert.equal(clockRatio(1,12000,12000,1),1);assert.ok(clockRatio(1,15000,12000,1)>1);assert.ok(clockRatio(1,9000,12000,1)<1);assert.ok(clockRatio(1,1e9,12000,100)<=1.001)});
test('two-hour simulated clock mismatch remains bounded',()=>{for(const ppm of [-200,200]){let q=12000,r=1;for(let i=0;i<360000;i++){q+=960*(1+ppm/1e6-r);r=clockRatio(r,q,12000,.02);assert.ok(q>6000&&q<18000)}assert.ok(Math.abs(r-(1+ppm/1e6))<.00001)}});
