const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {test} = require('node:test');
async function saveKey(key) {
  const nodes = {}, writes = [];
  const get = id => nodes[id] ||= {value:'',checked:false,events:{},addEventListener(type,fn){this.events[type]=fn;},replaceChildren(){}};
  const context = {document:{getElementById:get},chrome:{storage:{local:{get:async()=>({}),set:async value=>writes.push(value)}},permissions:{getAll:async()=>({origins:[]})}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../core.js'),'utf8'),context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../options.js'),'utf8'),context);
  await new Promise(resolve=>setImmediate(resolve));
  get('key').value=key;get('model').value='gemini-3.5-flash-lite';
  await get('settings').events.submit({preventDefault(){}});
  return {writes,status:get('status').textContent};
}
test('opaque synthetic keys accept punctuation and lengths beyond previous limit',async()=>{
  for(const key of ['synthetic.test+/=token','x'.repeat(300),'short-test']) {
    const result=await saveKey(key);assert.equal(result.writes[0].geminiApiKey,key);
  }
});
test('surrounding whitespace is trimmed, internal whitespace and non-ASCII rejected',async()=>{
  assert.equal((await saveKey('  synthetic.token\n')).writes[0].geminiApiKey,'synthetic.token');
  for(const key of ['synthetic token','synthetic\ntoken','synthetic\u200btoken','한글']) {
    const result=await saveKey(key);assert.equal(result.writes.length,0);assert.match(result.status,/공백/);
  }
});
test('empty key preserves existing credential',async()=>{
  const result=await saveKey('');assert.equal(Object.hasOwn(result.writes[0],'geminiApiKey'),false);
});
