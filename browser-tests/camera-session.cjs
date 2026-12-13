// Exercise the hosted event handlers without opening a camera or accessing a network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const path = require('node:path');

function setup(){
  let frames=0, stopped=0;
  const controls=new Map(), downloads=[], timers=[];
  const drawing=new Proxy({}, {get:()=>()=>{}});
  function element(id){
    if(!controls.has(id)){
      const listeners={};
      controls.set(id,{
        files:[],style:{},dataset:{},value:'',currentTime:91,videoWidth:640,videoHeight:360,readyState:4,
        getContext:()=>drawing,load(){},play(){},removeAttribute(){},
        replaceChildren(...items){this.value=items[0]?.value||'';},
        addEventListener(type,fn){(listeners[type]??=[]).push(fn);},
        dispatchEvent(event){return Promise.all((listeners[event.type]||[]).map(fn=>fn(event)));},
      });
    }
    return controls.get(id);
  }
  const env=vm.createContext({
    Event,Blob,URL,Option:class{constructor(value){this.value=value;}},
    document:{getElementById:element,createElement(){return {click(){downloads.push(this.href);}};}},
    navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){stopped++;}}]})}},
    window:{addEventListener(){},tf:{},cocoSsd:{load:async()=>({
      async detect(video){video.currentTime+=1;frames++;return [{class:'car',bbox:[5,6,25,45],score:.9}];}
    })}},
    location:{origin:'https://example.invalid'},
    setTimeout(fn){timers.push(fn);},
    fetch:()=>new Promise(()=>{}),
  });
  for(const f of ['app.js','detect.js'])
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public',f),'utf8'),env);
  return {element,timers,downloads,stopped:()=>stopped,frames:()=>frames,
    click:id=>element(id).dispatchEvent(new Event('click')),
    rows:()=>JSON.parse(vm.runInContext('JSON.stringify(records)',env))};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('stopping a camera saves completed observations and permits export',async()=>{
  const run=setup();
  await run.click('device-camera');
  const scanning=run.click('analyze');
  await tick();
  for(let n=0;n<2;n++){run.timers.shift()();await tick();}
  await run.click('device-camera');
  run.timers.shift()();
  await scanning;
  assert.equal(run.stopped(),1);
  assert.equal(run.frames(),3);
  assert.deepEqual(run.rows().map(r=>[r.time,r.count]),[[0,null],[1,null],[2,1]]);
  assert.match(run.element('status').textContent,/export/);
  for(const format of ['csv','json'])await run.click(format);
  assert.equal(run.downloads.length,2);
  for(const url of run.downloads)URL.revokeObjectURL(url);
});
test('switching to a new recording cancels in-flight observations',async()=>{
  const run=setup();
  await run.click('device-camera');
  const scanning=run.click('analyze');
  await tick();
  const input=run.element('recording-file');
  input.files=[new Blob(['fixture'])];
  await input.dispatchEvent({type:'change',target:input});
  run.timers.shift()();
  await scanning;
  assert.equal(run.stopped(),1);
  assert.deepEqual(run.rows(),[]);
  assert.match(run.element('source').textContent,/Local recording/);
  URL.revokeObjectURL(run.element('video').src);
});
