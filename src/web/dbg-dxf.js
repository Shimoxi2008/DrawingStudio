const DXF = require('./dxf.js');
function circleSegs(cx, cy, r, n) { const s = []; for (let i = 0; i < n; i++) { const a0 = i/n*2*Math.PI, a1 = (i+1)/n*2*Math.PI; s.push([cx+Math.cos(a0)*r, cy+Math.sin(a0)*r, cx+Math.cos(a1)*r, cy+Math.sin(a1)*r]); } return s; }
const lines = circleSegs(50, 50, 10, 64);
const views = { front: { w: 100, h: 100, lines, hidden: [], centers: [], dimH: { value: 100, dia: false }, dimV: { value: 100, dia: false } } };
const text = DXF.build({ sheet: 'A4', projection: 'first', frame: true, title: 'T', scale: 'fit', cells: [{ view: 'front', row: 0, col: 0 }], views, labels: { front: '主视图' }, dims: true });
console.log('len', text.length);
console.log('DIMENSION count', (text.match(/DIMENSION/g) || []).length);
console.log('CIRCLE count', (text.match(/\nCIRCLE\n/g) || []).length);
const idx = text.indexOf('DIMENSION');
console.log(JSON.stringify(text.slice(Math.max(0,idx-200), idx+400)));
