const DXF = require("./dxf.js");
const views = { front: { w: 40, h: 40, lines: [[0,0,40,0],[40,0,40,40],[40,40,0,40],[0,40,0,0]], hidden: [], centers: [], dimH:{value:40,dia:false}, dimV:{value:40,dia:false} } };
const cells=[{view:"front",row:0,col:0}];
const a = DXF.build({ sheet:"A4", frame:true, cells, views, labels:{front:"主视图"}, dims:true, ratio: 1 });
const b = DXF.build({ sheet:"A4", frame:true, cells, views, labels:{front:"主视图"}, dims:true, ratio: 2 });
function firstCircleX(txt){ return null; }
// 用 DIMENSION 的 42 组码量出的总体标注值不变，这里比较轮廓线坐标跨度
function spanOf(txt){
  const xs=[]; let m; const re=/\nLINE\n[\s\S]*?\n10\n([-\d.]+)\n20\n([-\d.]+)\n30\n0\.0\n11\n([-\d.]+)\n21\n([-\d.]+)/g;
  while((m=re.exec(txt))){ xs.push(+m[1], +m[3]); }
  return xs.length ? Math.max(...xs)-Math.min(...xs) : 0;
}
console.log("ratio1 span", spanOf(a).toFixed(2), "ratio2 span", spanOf(b).toFixed(2));
process.exit(spanOf(b) > spanOf(a) * 1.5 ? 0 : 1);
