const DXF = require("./dxf.js");
function circleSegs(cx, cy, r, n) { const s=[]; for(let i=0;i<n;i++){const a0=i/n*2*Math.PI,a1=(i+1)/n*2*Math.PI;s.push([cx+Math.cos(a0)*r,cy+Math.sin(a0)*r,cx+Math.cos(a1)*r,cy+Math.sin(a1)*r]);} return s; }
const rect=[[0,0,20,0],[20,0,20,20],[20,20,0,20],[0,20,0,0]];
const views={front:{w:20,h:20,lines:rect.concat(circleSegs(10,10,2,64)),hidden:[],centers:[],dimH:{value:20,dia:false},dimV:{value:20,dia:false}}};
const cells=[{view:"front",row:0,col:0}];
function radius(txt){ const m=/\nCIRCLE\n[\s\S]*?\n40\n([\d.]+)/.exec(txt); return m?+m[1]:null; }
function dims(txt){ return Array.from(new Set(txt.match(/ø[\d.]+/g)||[])); }
const a=DXF.build({sheet:"A4",frame:true,cells,views,labels:{front:"主视图"},dims:true,ratio:1});
const b=DXF.build({sheet:"A4",frame:true,cells,views,labels:{front:"主视图"},dims:true,ratio:2});
const c=DXF.build({sheet:"A4",frame:true,cells,views,labels:{front:"主视图"},dims:true,ratio:5});
console.log("r1",radius(a),"r2",radius(b),"r5(clamped)",radius(c),"dims",dims(a));
process.exit(radius(a)===2 && radius(b)===4 && dims(a).includes("ø4") ? 0 : 1);
