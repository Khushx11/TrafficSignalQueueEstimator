"use strict";
function insidePolygon([x,y], polygon) {
  let inside=false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const [a,b]=polygon[i], [c,d]=polygon[j];
    if ((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a) inside=!inside;
  }
  return inside;
}

function trackVehicles(detections, previous, nextId) {
  const unused=new Set(previous);
  return detections.filter(d=>["car","truck","bus","motorcycle"].includes(d.class)).map(d=>{
    const [x,y,w,h]=d.bbox, point=[x+w/2,y+h];
    const distance=t=>Math.hypot(t.point[0]-point[0],t.point[1]-point[1]);
    const best=[...unused].sort((a,b)=>distance(a)-distance(b))[0];
    const match=best && distance(best)<Math.max(8,w*.45);
    if(match) unused.delete(best);
    const still=match && distance(best)<=Math.max(2,w*.07) ? best.still+1 : 0;
    return {id:match?best.id:nextId(),box:[x,y,x+w,y+h],point,still,score:d.score,category:d.class};
  });
}

if(typeof document!=="undefined") {
  let model, active;
  const inject=src=>new Promise((resolve,reject)=>{
    const tag=document.createElement("script");
    tag.src="/detector/"+src; tag.onload=resolve;
    tag.onerror=()=>reject(Error("Cannot load the detector. Check the connection and retry."));
    document.head.append(tag);
  });
  async function detector(){
    if(!window.tf) await inject("tf.min.js");
    if(!window.cocoSsd) await inject("coco-ssd.min.js");
    return window.cocoSsd.load({modelUrl:location.origin+"/detector/model.json"});
  }
  const button=element("analyze"), statusNode=element("status");
  function stop(){if(active) active.cancelled=true;}
  button.addEventListener("finish-camera",()=>{
    if(active && active.live){
      active.cancelled=true;
      if(active.rows.length) publish(active.rows);
    }
  });
  function publish(rows){
    load(rows,"Browser detector · stationary vehicle estimates");
    seek.value=rows[rows.length-1].time;
    render();
  }
  for(const id of ["device-camera","sample-video","recording-file","predictions","mark-camera"])
    element(id).addEventListener(id==="recording-file"||id==="predictions"?"change":"click",stop);
  button.addEventListener("click",async()=>{
    if(active){active.save=true;stop();return;}
    if(stoppedCamera || !video.videoWidth || video.readyState<2){statusNode.textContent="Play or load a recording or start the camera first.";return;}
    const run=active={cancelled:false,live:!!capture,rows:[]}, version=sourceVersion;
    const current=()=>!run.cancelled && version===sourceVersion;
    const live=run.live;
    let start=video.currentTime;
    let tracks=[], id=0;
    const rows=run.rows;
    button.textContent="Stop detection";
    try{
      const config=element("camera-config").files[0];
      const lanes=config?JSON.parse(await config.text()).lanes:[{id:"full frame",polygon:null}];
      if(!Array.isArray(lanes)||!lanes.length||lanes.some(l=>!l?.id||(config&&
        (!Array.isArray(l.polygon)||l.polygon.length<3||l.polygon.some(p=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite))))))
        throw Error("Choose a camera JSON with lane IDs and pixel polygons.");
      if(!current())return;
      if(!live)video.pause();
      statusNode.textContent="Loading SSD Lite MobileNet v2…";
      model ||= await detector();
      if(live) start=video.currentTime;
      for(let n=0;n<60 && current();n++){
        if(!live && start+n>=video.duration)break;
        if(!live && Math.abs(video.currentTime-start-n)>.01){
          video.currentTime=start+n;
          for(let i=0;i<120 && current() && (video.seeking||video.readyState<2);i++)
            await new Promise(r=>setTimeout(r,50));
          if(video.seeking||video.readyState<2)throw Error("Cannot seek this recording. Try another format.");
        }
        if(!current()||video.currentTime-start>60)break;
        const time=live ? Math.round((video.currentTime-start)*10)/10 : video.currentTime;
        const found=await model.detect(video,60,.45);
        if(!current())break;
        tracks=trackVehicles(found,tracks,()=>++id);
        for(const laneInfo of lanes){
          const inLane=tracks.filter(t=>!laneInfo.polygon||insidePolygon(t.point,laneInfo.polygon));
          const visible_ids=inLane.filter(t=>t.still>=2).map(t=>t.id);
          rows.push({lane:String(laneInfo.id),time,state:n<2?"uncertain":"estimate",count:n<2?null:visible_ids.length,
            visible_ids,tracks:inLane,model:"COCO SSD Lite + image motion",phase:"unknown"});
        }
        statusNode.textContent="Observation "+(n+1)+" · "+tracks.length+" vehicles detected";
        paintOverlay(rows[rows.length-lanes.length]);
        if(live)await new Promise(r=>setTimeout(r,900));
      }
      if(version===sourceVersion && rows.length && (!run.cancelled||run.save)){
        publish(rows);
        statusNode.textContent="Review the counts and export JSON or CSV. The first two observations are uncertain.";
      }else if(run.save && version===sourceVersion) statusNode.textContent="Detection stopped.";
      else if(current())statusNode.textContent="Rewind the recording and try again.";
    }catch(e){if(current())statusNode.textContent=e.message || "Analysis failed. Retry with a shorter clip.";}
    finally {active=null;button.textContent="Run detector";}
  });
}
if(typeof module!=="undefined")module.exports={insidePolygon,trackVehicles};
