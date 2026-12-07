const D = require("./drawing-sheet.js");
const views = { front: { span: 100, content: "", w: 100, h: 100 }, side: { span: 100, content: "", w: 100, h: 100 }, top: { span: 100, content: "", w: 100, h: 100 } };
const cells = [{ view: "front", row: 0, col: 0 }, { view: "side", row: 0, col: 1 }, { view: "top", row: 1, col: 0 }];
const svg = D.render({ sheet: "A4", projection: "first", frame: true, scale: "1:1", title: "T" }, views, []);
const m = svg.match(/data-view-span="100" data-view-size="([\d.]+)"/);
console.log("viewSize", m && m[1], "expect", (100 * 300 / 252).toFixed(3));
process.exit(m && Math.abs(+m[1] - 100 * 300 / 252) < 0.2 ? 0 : 1);
