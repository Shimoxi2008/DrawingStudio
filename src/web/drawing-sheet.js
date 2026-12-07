/* Engineering drawing sheet layout. Pure helpers are also usable by Node tests.
   ------------------------------------------------------------
   2026-12 修订（真比例 + GB/T 字高）：
     · 视图一律按「比例 × span」出图；fit 不再把每个视图各自塞满格子，
       而是先算一个统一比例 k，再吸附到 GB/T 14690 的标准比例，
       所有视图共用同一比例——这样「长对正 / 高平齐」才是真的对齐。
     · 图面字统一 3.5mm（GB/T 14691，汉字不小于 3.5mm），
       包括视图标签、标题栏、剖切符号字母，以及视图内部被整体缩放的尺寸数字
       （按 300 单位视口换算，保证落在纸面就是 3.5mm）。
     · 线宽按 GB/T 4457.4：粗实线 0.5，细线 0.25；图框 0.5，标题栏细线 0.25。
     · 图框、标题栏的毫米坐标与原来完全一致，normalize / 现有 API 不变。
*/
(function(root){
  'use strict';
  // GB/T 14689 基本幅面，横向（长边水平）。
  const papers={A4:[297,210],A3:[420,297],A2:[594,420],A1:[841,594]};

  /* ---------- 图面常量（毫米） ---------- */
  const TEXT_MM = 3.5;                 // 字高：GB/T 14691，汉字不小于 3.5
  const TEXT_SMALL_MM = 2.5;           // 备用小字（暂未启用，留作注记）
  const LW = { thick: 0.5, thin: 0.25 };   // 线宽 b / b/2（GB/T 4457.4）
  const FRAME_INSET = 5;               // 图框距纸边 5mm（留装订边）
  const TB_W = 180, TB_H = 56;         // 标题栏 180×56
  const MARGIN = 10, FOOTER = 58;      // 视图区留边与标题栏占位
  const VIEW_VB = 300;                 // 视图内容的坐标系（app.js paintCell 固定 300）
  const VIEW_PLOT = 252;               // 视图里真正画零件的边长（app.js 的 plot.size）；四周留 10+38
  const LABEL_BAND = 6;                // 单元格顶部留给「主视图」标签的高度
  const VIEW_PAD = 2;

  /* GB/T 14690 标准比例（从大到小）。fit 时取「不超过可用空间」的最大一档。 */
  const SCALE_LADDER = [
    { r: 5,     text: '5:1' },
    { r: 2,     text: '2:1' },
    { r: 1,     text: '1:1' },
    { r: 1/2,   text: '1:2' },
    { r: 1/2.5, text: '1:2.5' },
    { r: 1/5,   text: '1:5' },
    { r: 1/10,  text: '1:10' },
    { r: 1/20,  text: '1:20' },
    { r: 1/50,  text: '1:50' }
  ];

  function layout(method){
    // 主/俯/左三种观察方向固定不变，只切换投影法对应的图面摆放。
    return method==='third'
      ? {top:{row:0,col:1},left:{row:1,col:0},front:{row:1,col:1},preview:{row:0,col:0}}
      : {front:{row:0,col:0},left:{row:0,col:1},top:{row:1,col:0},preview:{row:1,col:1}};
  }

  /* ============================================================
     六视图目录
     ------------------------------------------------------------
     每个视图用 (axis,sign,hx,hy,flipH,flipV) 描述，与 HLR 的取法一致：
       depth = -coord[axis] * sign        （越小越靠近观察者）
       u     =  coord[hx] * flipH
       v     =  coord[hy] * flipV
     三个视图必须满足：
       长对正  主视图与俯视图的 u 映射相同
       高平齐  主视图与侧视图的 v 映射相同
     这两条由单测直接断言，避免手改参数后错位。
     ============================================================ */
  const VIEW_CATALOG = {
    front:  { label:'主视图', desc:'从前向后', u:'+x', v:'+y', axis:2, sign:-1, hx:0, hy:1 },
    back:   { label:'后视图', desc:'从后向前', u:'-x', v:'+y', axis:2, sign: 1, hx:0, hy:1, flipH:-1 },
    left:   { label:'左视图', desc:'从左向右', u:'-z', v:'+y', axis:0, sign:-1, hx:2, hy:1, flipH:-1 },
    right:  { label:'右视图', desc:'从右向左', u:'+z', v:'+y', axis:0, sign: 1, hx:2, hy:1 },
    top:    { label:'俯视图', desc:'从上向下', u:'+x', v:'-z', axis:1, sign: 1, hx:0, hy:2, flipV:-1 },
    topMir: { label:'俯视图', desc:'从上向下', u:'-x', v:'-z', axis:1, sign: 1, hx:0, hy:2, flipH:-1, flipV:-1 },
    topZ:   { label:'俯视图', desc:'从上向下', u:'+z', v:'-x', axis:1, sign: 1, hx:2, hy:0, flipV:-1 },
    topZn:  { label:'俯视图', desc:'从上向下', u:'-z', v:'+x', axis:1, sign: 1, hx:2, hy:0, flipH:-1 },
    bottom: { label:'仰视图', desc:'从下向上', u:'+x', v:'+z', axis:1, sign:-1, hx:0, hy:2 }
  };

  /* 主视图方向 → 三视图组合。side 为观察者右手侧还是左手侧。 */
  const TRIADS = {
    '-z': { front:'front', side:{ left:'left',  right:'right' }, top:'top' },
    '+z': { front:'back',  side:{ left:'right', right:'left'  }, top:'topMir' },
    '-x': { front:'left',  side:{ left:'back',  right:'front' }, top:'topZn' },
    '+x': { front:'right', side:{ left:'front', right:'back'  }, top:'topZ' }
  };

  function viewDef(name, mirror){
    const base = VIEW_CATALOG[name];
    if (!base) throw new Error('未知视图：' + name);
    const out = Object.assign({}, base, { name });
    if (mirror) out.flipH = -(out.flipH || 1);
    return out;
  }

  /* 解析当前设置对应的三视图。 */
  function resolveViews(opts = {}) {
    const dir = TRIADS[opts.frontDir] ? opts.frontDir : '-z';
    const triad = TRIADS[dir];
    const sideName = triad.side[opts.side === 'right' ? 'right' : 'left'];
    const mirror = !!opts.mirror;
    return {
      frontDir: dir,
      front: viewDef(triad.front, mirror),
      side: viewDef(sideName, mirror),
      top: viewDef(triad.top, mirror)
    };
  }

  /* 槽位布局：4 个固定格子，自定义时由用户指定每个格子放什么。 */
  const SLOT_COUNT = 4;
  const SLOT_NAMES = ['front', 'side', 'top', 'preview'];
  const DEFAULT_ASSIGN = ['front', 'side', 'top', 'preview'];
  // layout() 用 'left' 作为侧视图的键，槽位名用 'side'
  const LAYOUT_KEY = { front:'front', side:'left', top:'top', preview:'preview' };

  // 四个格子的固定位置：左上、右上、左下、右下
  const SLOT_POS = [[0, 0], [0, 1], [1, 0], [1, 1]];

  /* 由投影法推出「格子位置 → 视图」的默认分配。 */
  function defaultAssign(projection) {
    const pos = layout(projection === 'third' ? 'third' : 'first');
    const arr = new Array(SLOT_COUNT).fill(null);
    Object.keys(pos).forEach(name => {
      const p = pos[name];
      const slotName = name === 'left' ? 'side' : name;
      const idx = p.row * 2 + p.col;
      if (idx >= 0 && idx < SLOT_COUNT) arr[idx] = slotName;
    });
    SLOT_NAMES.forEach(n => { if (!arr.includes(n)) arr[arr.indexOf(null)] = n; });
    return arr;
  }

  /* assignment[i] = 第 i 个格子（左上/右上/左下/右下）放哪个视图。
     自定义布局时由用户指定；缺项补默认、重复让位、非法丢弃，最终一定是四个名字的排列。 */
  function layoutSlots(projection, assignment) {
    const base = defaultAssign(projection);
    const wanted = Array.isArray(assignment) && assignment.length === SLOT_COUNT ? assignment : base;
    const order = [];
    wanted.forEach(n => {
      const m = n === 'left' ? 'side' : n;
      if (SLOT_NAMES.includes(m) && !order.includes(m)) order.push(m);
    });
    SLOT_NAMES.forEach(n => { if (!order.includes(n)) order.push(n); });
    return order.map((name, i) => ({
      slot: i, view: name, row: SLOT_POS[i][0], col: SLOT_POS[i][1]
    }));
  }

  function escape(s){
    return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
  }
  function normalize(input={}){
    const sheet=papers[input.sheet]?input.sheet:'A4';
    const scale=String(input.scale||'fit').trim();
    if(scale!=='fit'&&!/^\d+(?:\.\d+)?\s*:\s*\d+(?:\.\d+)?$/.test(scale))throw new Error('比例请填写 正数:正数，或 fit');
    if(scale!=='fit'&&scale.split(':').some(v=>Number(v)<=0))throw new Error('比例两侧必须大于零');
    const clip=(v,n)=>String(v??'').slice(0,n);
    return {
      sheet,
      projection:input.projection==='third'?'third':'first',
      frame:input.frame!==false,
      title:clip(input.title,40)||'工程制图',
      drawingNo:clip(input.drawingNo,24),
      material:clip(input.material,20),
      drawnBy:clip(input.drawnBy,16),
      date:clip(input.date,16),
      checkedBy:clip(input.checkedBy,16),
      sheetIndex:clip(input.sheetIndex,10)||'1/1',
      frontDir:TRIADS[input.frontDir]?input.frontDir:'-z',
      side:input.side==='right'?'right':'left',
      mirror:!!input.mirror,
      slotAssign:Array.isArray(input.slotAssign)&&input.slotAssign.length===SLOT_COUNT?input.slotAssign.slice():null,
      scale
    };
  }

  /* 比例字符串 → 倍数（"1:2" → 0.5）。非法时返回 null。 */
  function scaleRatio(text){
    if(!text || text==='fit') return null;
    const parts=String(text).split(':');
    if(parts.length!==2) return null;
    const a=Number(parts[0]),b=Number(parts[1]);
    if(!(a>0)||!(b>0)) return null;
    return a/b;
  }

  /* fit 时按「装得下」的最大一档标准比例。k 为可用空间/span。 */
  function fitScale(k){
    if(!(k>0)||!isFinite(k)) return SCALE_LADDER[SCALE_LADDER.length-1];
    for(const s of SCALE_LADDER){ if(s.r<=k*1.0005) return s; }
    return SCALE_LADDER[SCALE_LADDER.length-1];
  }

  /* 视图内部是 300×300 单位，落纸 S 毫米 → 1 单位 = S/300 毫米。
     把里面的 font-size 全改写成「落纸正好 3.5mm」的单位值。 */
  function fitViewText(content, sizeMM){
    const src=String(content||'');
    if(!(sizeMM>0)) return src;
    const units=(TEXT_MM*VIEW_VB/sizeMM).toFixed(2);
    return src
      .replace(/font-size\s*=\s*"([^"]*)"/g, 'font-size="'+units+'"')
      .replace(/font-size\s*=\s*'([^']*)'/g, "font-size='"+units+"'")
      .replace(/font-size\s*:\s*[^;"'}]+/g, 'font-size:'+units+'px');
  }

  /* 剖切符号：一条剖切位置线 + 两端转向箭头 + 大写字母。
     section: { label, axis, offset, keep, bounds } */
  function sectionMark(section, box){
    const label=escape(section.label||'A');
    const arm=3.5;                       // 箭头臂长 3.5mm
    const dir=section.keep==='positive'?1:-1;
    const {x,y0,y1}=box;
    const arrow=(cy,sign)=>`M${x} ${cy}l${sign*arm} -1.8 M${x} ${cy}l${sign*arm} 1.8`;
    return `<g stroke="#c0603a" fill="#c0603a" stroke-width="${LW.thin}" data-section="${label}">`
      + `<path d="M${x} ${y0}V${y1} ${arrow(y0,dir)} ${arrow(y1,-dir)}" fill="none" stroke-width="${LW.thick}"/>`
      + `<text x="${x+dir*4.2}" y="${y0-1.2}" font-size="${TEXT_MM}">${label}</text>`
      + `<text x="${x-dir*4.2}" y="${y1+5}" font-size="${TEXT_MM}" text-anchor="${dir>0?'start':'end'}">${label}</text>`
      + `<text x="${x+3}" y="${(y0+y1)/2}" font-size="${TEXT_MM}">${label}—${label}</text>`
      + `</g>`;
  }

  function titleBlock(state,w,h){
    // 标准标题栏：180 × 56 mm，四行；列宽 90 / 45 / 45。（毫米坐标与旧版一致）
    const bw=TB_W,bh=TB_H,bx=w-MARGIN-bw,by=h-MARGIN-bh,row=bh/4;
    const c1=90,c2=45;
    const xs=[bx,bx+c1,bx+c1+c2,bx+bw];
    const ys=[by,by+row,by+2*row,by+3*row,by+bh];
    let g=`<g stroke="black" stroke-width="${LW.thin}" fill="none"><rect x="${bx}" y="${by}" width="${bw}" height="${bh}"/>`;
    for(let i=1;i<4;i++)g+=`<path d="M${xs[0]} ${ys[i]}H${xs[3]}"/>`;
    g+=`<path d="M${xs[1]} ${ys[0]}V${ys[4]} M${xs[2]} ${ys[0]}V${ys[4]}"/></g>`;
    const cell=(col,rowIdx,label,value)=>{
      const x=xs[col]+2.4,y=ys[rowIdx]+row*0.66;
      return `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${TEXT_MM}" fill="#5b6b60">${label}</text>`
        + `<text x="${xs[col+1]-2.4}" y="${y}" font-family="sans-serif" font-size="${TEXT_MM}" fill="black" text-anchor="end">${escape(value)}</text>`;
    };
    const scaleText=state.scale==='fit'?'适合图幅':state.scale;
    g+=cell(0,0,'零件名称',state.title);
    g+=cell(1,0,'图号',state.drawingNo||'—');
    g+=cell(0,1,'材料',state.material||'—');
    g+=cell(1,1,'比例',scaleText);
    g+=cell(0,2,'制图',state.drawnBy||'—');
    g+=cell(1,2,'日期',state.date||'—');
    g+=cell(0,3,'审核',state.checkedBy||'—');
    g+=cell(1,3,'张次',state.sheetIndex);
    // 可点编辑格：透明矩形覆盖每个可改字段，供应用层挂就地编辑
    const fields=[[0,0,'title'],[1,0,'drawingNo'],[0,1,'material'],[1,1,'scale'],[0,2,'drawnBy'],[1,2,'date'],[0,3,'checkedBy'],[1,3,'sheetIndex']];
    fields.forEach(([c,r,key])=>{
      g+=`<rect x="${xs[c]}" y="${ys[r]}" width="${xs[c+1]-xs[c]}" height="${row}" fill="transparent" style="cursor:pointer" data-tb-field="${key}"><title>点击编辑</title></rect>`;
    });
    g+=`<text x="${xs[2]+2.4}" y="${ys[0]+row*0.66}" font-family="sans-serif" font-size="${TEXT_MM}" fill="black">${state.sheet}</text>`;
    g+=`<text x="${xs[2]+2.4}" y="${ys[1]+row*0.66}" font-family="sans-serif" font-size="${TEXT_MM}" fill="black">${state.projection==='first'?'第一角法':'第三角法'}</text>`;
    g+=`<text x="${xs[2]+2.4}" y="${ys[2]+row*0.66}" font-family="sans-serif" font-size="${TEXT_MM}" fill="#5b6b60">单位 mm</text>`;
    return g;
  }

  /* 视图区尺寸：视图中扣除标签带与内边距后，单个视图最大可用的正方形边长（mm）。 */
  function viewBox(w,h){
    const cellW=(w-MARGIN*2)/2;
    const cellH=(h-MARGIN*2-FOOTER)/2;
    return {
      cellW, cellH,
      availW: cellW-VIEW_PAD*2-2,
      availH: cellH-LABEL_BAND-VIEW_PAD*2
    };
  }

  /* 渲染。返回 SVG 字符串（与旧 API 一致）。 */
  function render(state,views,sections){
    return renderEx(state,views,sections).svg;
  }

  /* 渲染并返回元信息：{ svg, scale, ratio, views:{k:{size,span}}, textMM }。
     app.js 之后要显示「本次实际比例」或做 PDF 校验可以直接读。 */
  function renderEx(state,views,sections){
    state=normalize(state);
    const [w,h]=papers[state.sheet];
    const cells=layoutSlots(state.projection,state.slotAssign);
    const triad=resolveViews({frontDir:state.frontDir,side:state.side,mirror:state.mirror});
    const sideRole = triad.side.name==='left' ? '左视图' : triad.side.name==='right' ? '右视图' : '侧视图';
    const labelOf={front:'主视图',side:sideRole,top:'俯视图'};
    const {cellW,cellH,availW,availH}=viewBox(w,h);

    /* 先把要出的视图和它们的 span 收齐，再统一算比例。
       fit：所有视图共用同一个比例（否则各视图比例不同，长对正就是假的）。 */
    const wanted=[];
    let maxSpan=0;
    for(const c of cells){
      if(!c.view||c.view==='preview')continue;
      const v=views&&views[c.view];
      if(!v)continue;
      const span=Number(v.span)||0;
      if(span>maxSpan)maxSpan=span;
      wanted.push({cell:c,view:v,span});
    }
    const room=Math.min(availW,availH);
    let ratio=scaleRatio(state.scale);
    let scaleText=state.scale;
    if(ratio===null){
      // 视图里 1 个模型单位只占 VIEW_PLOT/VIEW_VB 个画布单位，选比例时要把这段余量算进去
      const k=maxSpan>0?(room/maxSpan)*(VIEW_PLOT/VIEW_VB):1;
      const pick=fitScale(k);
      ratio=pick.r; scaleText=pick.text;
    }

    let s=`<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}" role="img" aria-label="工程图纸"`
      + ` data-sheet="${state.sheet}" data-scale="${escape(scaleText)}" data-ratio="${ratio}" data-text-mm="${TEXT_MM}">`
      + `<rect width="${w}" height="${h}" fill="white"/>`;
    if(state.frame){
      s+=`<rect x="${FRAME_INSET}" y="${FRAME_INSET}" width="${w-FRAME_INSET*2}" height="${h-FRAME_INSET*2}" fill="none" stroke="black" stroke-width="${LW.thick}"/>`;
    }

    const placed={};
    const meta={};
    for(const item of wanted){
      const {cell:c,view:v,span}=item;
      const x=MARGIN+c.col*cellW,y=MARGIN+c.row*cellH;
      /* 真比例：视图落纸尺寸 = 比例 × span × (画布/绘图区)。
         视图里模型只画在 VIEW_PLOT 见方的绘图区，直接按 span 铺满画布会整体缩 252/300 = 84%。 */
      const size=span>0?ratio*span*(VIEW_VB/VIEW_PLOT):room;
      if(size>availW+0.01||size>availH+0.01){
        throw new Error('所选比例超过图幅，请减小比例或选择更大图幅');
      }
      const ox=x+VIEW_PAD+(availW-size)/2;
      const oy=y+LABEL_BAND+VIEW_PAD+(availH-size)/2;
      placed[c.view]={x:ox,y:oy,size};
      meta[c.view]={size,span,ratio};
      s+=`<g data-sheet-view="${c.view}" data-row="${c.row}" data-col="${c.col}">`
        +`<text x="${x+2}" y="${y+4.4}" font-family="sans-serif" font-size="${TEXT_MM}">${labelOf[c.view]||c.view}</text>`
        +`<svg x="${ox.toFixed(3)}" y="${oy.toFixed(3)}" width="${size.toFixed(3)}" height="${size.toFixed(3)}" viewBox="0 0 ${VIEW_VB} ${VIEW_VB}"`
        +` data-view-span="${span}" data-view-size="${size.toFixed(3)}" data-view-ratio="${ratio}">`
        +fitViewText(v.content,size)
        +`</svg></g>`;
    }
    s+=titleBlock(Object.assign({},state,{scale:scaleText}),w,h);

    const list=Array.isArray(sections)?sections:(sections?[sections]:[]);
    const front=placed.front;
    if(front&&list.length){
      list.forEach(sec=>{
        const axis=sec.axis||'x';
        const b=sec.bounds||{min:{x:-1,y:-1,z:-1},max:{x:1,y:1,z:1}};
        const lo=axis==='x'?b.min.x:axis==='y'?b.min.y:b.min.z;
        const hi=axis==='x'?b.max.x:axis==='y'?b.max.y:b.max.z;
        const u=Math.max(.1,Math.min(.9,((sec.offset||0)-lo)/((hi-lo)||1)));
        s+=sectionMark(sec,{
          x:front.x+front.size*u,
          y0:front.y+front.size*0.12,
          y1:front.y+front.size*0.88
        });
      });
    }
    s+='</svg>';
    return { svg:s, scale:scaleText, ratio, textMM:TEXT_MM, views:meta, page:[w,h] };
  }

  const api={
    papers,layout,layoutSlots,normalize,render,renderEx,sectionMark,titleBlock,
    VIEW_CATALOG,TRIADS,resolveViews,viewDef,SLOT_NAMES,DEFAULT_ASSIGN,
    /* 新增：给 app.js / 测试读的常量与工具 */
    TEXT_MM,TEXT_SMALL_MM,LW,SCALE_LADDER,scaleRatio,fitScale,fitViewText,viewBox
  };
  if(typeof module==='object'&&module.exports)module.exports=api;else root.DrawingSheet=api;
})(typeof window==='object'?window:globalThis);
