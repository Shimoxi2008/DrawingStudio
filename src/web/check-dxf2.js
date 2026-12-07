const DXF = require('./dxf.js');
function circleSegs(cx, cy, r, n) { const s = []; for (let i = 0; i < n; i++) { const a0 = i/n*2*Math.PI, a1 = (i+1)/n*2*Math.PI; s.push([cx+Math.cos(a0)*r, cy+Math.sin(a0)*r, cx+Math.cos(a1)*r, cy+Math.sin(a1)*r]); } return s; }
const rect = [[0,0,100,0],[100,0,100,100],[100,100,0,100],[0,100,0,0]];
const lines = rect.concat(circleSegs(50, 50, 10, 64));
const views = { front: { w: 100, h: 100, lines, hidden: [], centers: [], dimH: { value: 100, dia: false }, dimV: { value: 100, dia: false } } };
const text = DXF.build({ sheet: 'A4', projection: 'first', frame: true, title: 'T', scale: 'fit', cells: [{ view: 'front', row: 0, col: 0 }], views, labels: { front: '主视图' }, dims: true });
const texts = Array.from(new Set(text.match(/ø[\d.]+/g) || []));
console.log('dim texts', texts, 'DIMENSION', (text.match(/DIMENSION/g)||[]).length);
process.exit(texts.includes('ø20') ? 0 : 1);
