const assert=require("node:assert/strict");
const {insidePolygon,trackVehicles}=require("../public/detect.js");
const lane=[[0,0],[100,0],[100,100],[0,100]];
assert(insidePolygon([50,50],lane));assert(!insidePolygon([120,50],lane));
let tracks=[],id=0;
for(const x of [10,11,10,20]){
 tracks=trackVehicles([{class:"car",bbox:[x,25,40,30]},{class:"person",bbox:[0,0,5,20]}],tracks,()=>++id);
 assert.equal(tracks.length,1);
 if(x===20) assert.equal(tracks[0].still,0);
 else if(x===10 && tracks[0].still) assert.equal(tracks[0].still,2);
}
assert.equal(id,1);
