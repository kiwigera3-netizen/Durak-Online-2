const fs=require('fs'),assert=require('assert');
const src=fs.readFileSync(__dirname+'/engine.js','utf8')+fs.readFileSync(__dirname+'/economy.js','utf8');
const L=new Function(src+';return {createGame,act,viewFor,freshSave,startStake,finishGame,abortGame,claimRank,claimTask,claimDaily,buy}')();
let games=0;
for(const deck of [24,36,52])for(const mode of ['podkidnoy','perevodnoy'])for(const throwers of ['all','near'])
for(let n=2;n<=Math.min(6,deck/6);n++)for(let k=0;k<150;k++){
 const ids=[...Array(n).keys()].map(String),g=L.createGame(ids,{deck,mode,throwers});let s=0;
 while(!g.over){const o=[];for(const id of ids){const m=L.viewFor(g,id).moves;m.attack.forEach(card=>o.push([id,{type:'attack',card}]));m.transfer.forEach(card=>o.push([id,{type:'transfer',card}]));for(const[card,ts]of Object.entries(m.defend))ts.forEach(target=>o.push([id,{type:'defend',card,target}]));if(m.take)o.push([id,{type:'take'}]);if(m.pass)o.push([id,{type:'pass'}]);}
  assert(o.length,'deadlock');const[id,a]=o[Math.random()*o.length|0];L.act(g,id,a);
  const all=[...g.deck,...g.players.flatMap(p=>p.hand),...g.table.flatMap(p=>[p.a,p.d]).filter(Boolean)];
  assert.strictEqual(all.length+g.discard,deck);assert.strictEqual(new Set(all).size,all.length);
  assert(g.table.length<=(g.bouts===0?5:6));assert(++s<40000);}
 games++;}
console.log('engine ok',games);
const s=L.freshSave();
assert(L.startStake(s,'a',500));assert(!L.startStake(s,'a',500));assert.strictEqual(s.chips,2500);
assert.strictEqual(L.finishGame(s,{gid:'a',fool:'x',you:'me',players:2,took:false}).net,500);assert.strictEqual(s.chips,3500);
assert.strictEqual(L.finishGame(s,{gid:'a',fool:'x',you:'me',players:2}),null);
L.startStake(s,'b',500);L.finishGame(s,{gid:'b',fool:null,you:'me',players:2});assert.strictEqual(s.chips,3500);
L.startStake(s,'c',600);L.finishGame(s,{gid:'c',fool:'me',you:'me',players:4});assert.strictEqual(s.chips,2900);
L.startStake(s,'d',100);L.abortGame(s,{leftByMe:false,share:50});assert.strictEqual(s.chips,2950);
L.startStake(s,'e',100);L.abortGame(s,{leftByMe:true});assert.strictEqual(s.chips,2850);
assert.strictEqual(L.claimTask(s,'clean'),700);assert.strictEqual(L.claimTask(s,'clean'),0);
assert.strictEqual(L.claimRank(s,1),0);s.peak=100;assert.strictEqual(L.claimRank(s,1),500);assert.strictEqual(L.claimRank(s,1),0);
assert.strictEqual(L.claimDaily(s),500);assert.strictEqual(L.claimDaily(s),0);
assert(!L.buy(s,'b','gold'));assert(L.buy(s,'b','emerald'));
console.log('economy ok');
