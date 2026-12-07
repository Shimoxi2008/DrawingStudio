const D = require("./drawing-sheet.js");
function run(span, scale) {
  const views = { front: { span, content: "", w: span, h: span }, side: { span, content: "", w: span, h: span }, top: { span, content: "", w: span, h: span } };
  const cells = [{ view: "front", row: 0, col: 0 }, { view: "side", row: 0, col: 1 }, { view: "top", row: 1, col: 0 }];
  const svg = D.render({ sheet: "A4", projection: "first", frame: true, scale, title: "T" }, views, []);
  const m = svg.match(new RegExp('data-view-span="' + span + '" data-view-size="([\\d.]+)"'));
  return m ? +m[1] : null;
}
const one = run(40, "1:1");
const expect = 40 * 300 / 252;
console.log("1:1 span40 size", one, "expect", expect.toFixed(2));
const fit = run(40, "fit");
console.log("fit size", fit);
const ratio = +(/data-ratio="([\d.]+)"/.exec(require("./drawing-sheet.js").render({sheet:"A4",projection:"first",frame:true,scale:"fit"}, {front:{span:40,content:""},side:{span:40,content:""},top:{span:40,content:""}}, [])) || [])[1];
console.log("fit ratio", ratio);
process.exit(one && Math.abs(one - expect) < 0.2 && fit && fit <= 300 ? 0 : 1);
