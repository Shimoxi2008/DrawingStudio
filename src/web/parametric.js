/* Parametric sketch model and constraint solver.
   Stable references use persisted loop/vertex IDs, never array indices or coordinates. */
(function (global) {
  'use strict';
  let nextId = 1;
  const uid = prefix => `${prefix}-${Date.now().toString(36)}-${(nextId++).toString(36)}`;
  const copy = x => JSON.parse(JSON.stringify(x));
  const dist = (a,b) => Math.hypot(b.x-a.x,b.y-a.y);

  function createModel() {
    return { schemaVersion:1, views:{front:[],left:[],top:[]}, constraints:[], dimensions:[], dependency:{edges:[]}, revision:0 };
  }
  function migrate(model, legacySketch) {
    const m = model && model.schemaVersion===1 ? model : createModel();
    ['front','left','top'].forEach(view=>{
      const old=(legacySketch&&legacySketch[view])||[];
      const stored=m.views[view]||[];
      m.views[view]=old.map((loop,i)=>{
        const existing=stored.find(x=>x.legacyIndex===i) || stored[i];
        if(existing && existing.vertices && existing.vertices.length===loop.length){
          existing.vertices.forEach((v,j)=>{v.x=loop[j][0];v.y=loop[j][1];});
          existing.legacyIndex=i; return existing;
        }
        return {id:uid('loop'),legacyIndex:i,view,closed:true,vertices:loop.map(([x,y])=>({id:uid('v'),x,y}))};
      });
    });
    m.constraints=Array.isArray(m.constraints)?m.constraints:[];
    m.dimensions=Array.isArray(m.dimensions)?m.dimensions:[];
    m.dependency=m.dependency||{edges:[]};
    return m;
  }
  function attachLoop(model, view, loop, legacyIndex, geometry=null) {
    const old=model.views[view].find(x=>x.legacyIndex===legacyIndex);
    if(old){model.constraints=model.constraints.filter(c=>!c.refs.some(r=>r.loopId===old.id));model.dimensions=model.dimensions.filter(d=>!d.refs.some(r=>r.loopId===old.id));}
    const rec={id:uid('loop'),legacyIndex,view,closed:true,geometry:geometry?copy(geometry):detectCircle(loop),vertices:loop.map(([x,y])=>({id:uid('v'),x,y}))};
    model.views[view][legacyIndex]=rec; model.revision++; return rec;
  }
  function detectCircle(loop){
    if(!loop||loop.length<12)return null;
    const cx=loop.reduce((s,p)=>s+p[0],0)/loop.length,cy=loop.reduce((s,p)=>s+p[1],0)/loop.length;
    const rs=loop.map(p=>Math.hypot(p[0]-cx,p[1]-cy)),r=rs.reduce((a,b)=>a+b,0)/rs.length;
    const err=Math.sqrt(rs.reduce((a,b)=>a+(b-r)**2,0)/rs.length);
    return r>0&&err/r<0.025?{type:'circle',center:{x:cx,y:cy},radius:r}:null;
  }
  function resolveLoop(model,ref){return (model.views[ref.view]||[]).find(l=>l.id===ref.loopId)||null;}
  function loopRecord(model, view, loopIndex) { return model.views[view]?.find(x=>x.legacyIndex===loopIndex)||null; }
  function edgeId(loop, aId, bId) { return `edge:${loop.id}:${[aId,bId].sort().join(':')}`; }
  function pointRef(loop, vertex) { return {kind:'point',id:vertex.id,loopId:loop.id,view:loop.view}; }
  function loopRef(loop) { return {kind:'loop',id:loop.id,loopId:loop.id,view:loop.view}; }
  function edgeRef(loop, a, b) { return {kind:'edge',id:edgeId(loop,a.id,b.id),loopId:loop.id,view:loop.view,a:a.id,b:b.id}; }
  function resolvePoint(model, ref) {
    const loop=(model.views[ref.view]||[]).find(x=>x.id===ref.loopId); if(!loop)return null;
    return loop.vertices.find(v=>v.id===ref.id)||null;
  }
  function resolveEdge(model, ref) {
    const loop=(model.views[ref.view]||[]).find(x=>x.id===ref.loopId); if(!loop)return null;
    const a=loop.vertices.find(v=>v.id===ref.a), b=loop.vertices.find(v=>v.id===ref.b);
    return a&&b?{loop,a,b}:null;
  }
  function addConstraint(model, type, refs, value, options={}) {
    const c={id:uid('c'),type,refs:copy(refs),value:Number.isFinite(value)?value:null,status:options.status||'driving',locked:!!options.locked,source:options.source||'user',residual:0};
    model.constraints.push(c);model.revision++;return c;
  }
  function addDimension(model, type, refs, value, tolerance={mode:'symmetric',plus:0,minus:0}, options={}) {
    const d={id:uid('dim'),type,refs:copy(refs),value:Number.isFinite(value)?value:null,tolerance:copy(tolerance),status:options.status||'reference',locked:!!options.locked,topologyKey:refs.map(r=>r.id).join('|'),actual:null,outOfTolerance:false};
    model.dimensions.push(d);
    if(d.status==='driving'||d.locked){
      const kind=type==='length'?'fixedLength':type==='distance'?'distance':type==='horizontalDistance'?'horizontalDistance':type==='verticalDistance'?'verticalDistance':type;
      d.constraintId=addConstraint(model,kind,refs,value,{status:'driving',locked:d.locked,source:d.id}).id;
    }
    model.revision++;return d;
  }
  function setDimensionValue(model,dimensionId,value){
    const d=model.dimensions.find(x=>x.id===dimensionId);if(!d)throw new Error('尺寸 ID 不存在');
    if(!Number.isFinite(value)||value<=0)throw new Error('尺寸值必须大于零');
    d.value=value;d.status='driving';d.locked=false;
    let c=model.constraints.find(x=>x.id===d.constraintId||x.source===d.id);
    if(c){c.value=value;c.status='driving';}
    else {c=addConstraint(model,d.type==='length'?'fixedLength':d.type,d.refs,value,{status:'driving',source:d.id});d.constraintId=c.id;}
    model.revision++;return d;
  }
  function setDimensionStatus(model,dimensionId,status){
    const d=model.dimensions.find(x=>x.id===dimensionId);if(!d)throw new Error('尺寸 ID 不存在');
    if(!['driving','reference','locked'].includes(status))throw new Error('尺寸状态无效');
    d.status=status;d.locked=status==='locked';
    const c=model.constraints.find(x=>x.id===d.constraintId||x.source===d.id);
    if(c){c.status=status==='reference'?'reference':'driving';c.locked=d.locked;}
    model.revision++;return d;
  }
  function actualDimension(model,d) {
    const refs=d.refs||[];
    if(d.type==='distance' && refs.length>=2){const a=resolvePoint(model,refs[0]),b=resolvePoint(model,refs[1]);return a&&b?dist(a,b):null;}
    if((d.type==='horizontalDistance'||d.type==='verticalDistance')&&refs.length>=2){const a=resolvePoint(model,refs[0]),b=resolvePoint(model,refs[1]);return a&&b?Math.abs(d.type==='horizontalDistance'?b.x-a.x:b.y-a.y):null;}
    if(d.type==='length'&&refs.length){const e=resolveEdge(model,refs[0]);return e?dist(e.a,e.b):null;}
    if((d.type==='diameter'||d.type==='radius')&&refs[0]){const loop=resolveLoop(model,refs[0]);if(loop?.geometry?.type==='circle')return d.type==='diameter'?loop.geometry.radius*2:loop.geometry.radius;return d.value??null;}
    if(d.type==='planeDistance'&&refs.length>=2)return Number.isFinite(d.actual)?d.actual:d.value;
    if(d.type==='angle'&&refs.length>=2){const a=resolveEdge(model,refs[0]),b=resolveEdge(model,refs[1]);if(a&&b){const u={x:a.b.x-a.a.x,y:a.b.y-a.a.y},v={x:b.b.x-b.a.x,y:b.b.y-b.a.y};return Math.acos(Math.max(-1,Math.min(1,(u.x*v.x+u.y*v.y)/(dist({x:0,y:0},u)*dist({x:0,y:0},v)))))*180/Math.PI;}}
    return null;
  }
  function toleranceBounds(d) {
    const t=d.tolerance||{};
    if(t.mode==='limits')return {lo:Number(t.lower),hi:Number(t.upper)};
    if(t.mode==='deviation')return {lo:d.value+Number(t.minus||0),hi:d.value+Number(t.plus||0)};
    const tol=Math.abs(Number(t.symmetric||t.plus||0));return {lo:d.value-tol,hi:d.value+tol};
  }
  function evaluateDimensions(model) {
    model.dimensions.forEach(d=>{d.actual=actualDimension(model,d);const b=toleranceBounds(d);d.outOfTolerance=Number.isFinite(d.actual)&&Number.isFinite(b.lo)&&Number.isFinite(b.hi)&&(d.actual<b.lo-1e-7||d.actual>b.hi+1e-7);});
    return model.dimensions;
  }
  function solve(model, options={}) {
    const maxIterations=options.maxIterations||80, tolerance=options.tolerance||1e-5;
    const snapshot=copy(model.views), constraintSnapshot=copy(model.constraints), dimensionSnapshot=copy(model.dimensions), affected=new Set(options.loopIds||[]);
    const points=[];Object.values(model.views).forEach(loops=>loops.forEach(l=>{if(!affected.size||affected.has(l.id))l.vertices.forEach(v=>points.push(v));}));
    const constraints=model.constraints.filter(c=>c.status!=='reference' && (!affected.size||c.refs.some(r=>affected.has(r.loopId))));
    const lookup=id=>{for(const loops of Object.values(model.views)){for(const l of loops){const p=l.vertices.find(v=>v.id===id);if(p)return p;}}return null;};
    const residual=c=>{
      const r=c.refs||[],e0=r[0]&&resolveEdge(model,r[0]),e1=r[1]&&resolveEdge(model,r[1]),p0=r[0]&&resolvePoint(model,r[0]),p1=r[1]&&resolvePoint(model,r[1]);
      if(c.type==='horizontal'&&e0)return e0.b.y-e0.a.y;
      if(c.type==='vertical'&&e0)return e0.b.x-e0.a.x;
      if(c.type==='fixedLength'&&e0)return dist(e0.a,e0.b)-c.value;
      if(c.type==='fixedPoint'&&p0){const target=c.target||{x:p0.x,y:p0.y};return Math.hypot(p0.x-target.x,p0.y-target.y);}
      if(c.type==='distance'&&p0&&p1)return dist(p0,p1)-c.value;
      if(c.type==='parallel'&&e0&&e1){const ax=e0.b.x-e0.a.x,ay=e0.b.y-e0.a.y,bx=e1.b.x-e1.a.x,by=e1.b.y-e1.a.y;return ax*by-ay*bx;}
      if(c.type==='perpendicular'&&e0&&e1){const ax=e0.b.x-e0.a.x,ay=e0.b.y-e0.a.y,bx=e1.b.x-e1.a.x,by=e1.b.y-e1.a.y;return ax*bx+ay*by;}
      if(c.type==='collinear'&&e0&&e1){const ax=e0.b.x-e0.a.x,ay=e0.b.y-e0.a.y,bx=e1.a.x-e0.a.x,by=e1.a.y-e0.a.y;return ax*by-ay*bx;}
      if(c.type==='midpoint'&&e0&&p1)return Math.hypot((e0.a.x+e0.b.x)/2-p1.x,(e0.a.y+e0.b.y)/2-p1.y);
      if(c.type==='concentric'&&r[0]&&r[1]){const a=resolveLoop(model,r[0]),b=resolveLoop(model,r[1]);if(a?.geometry?.type==='circle'&&b?.geometry?.type==='circle')return Math.hypot(a.geometry.center.x-b.geometry.center.x,a.geometry.center.y-b.geometry.center.y);}
      if(c.type==='symmetric'&&e0&&e1){const a=e0.a,b=e0.b,c0=e1.a,d=e1.b;return Math.hypot((a.x+b.x-c0.x-d.x)/2,(a.y+b.y-c0.y-d.y)/2);}
      return NaN;
    };
    const apply=c=>{
      const r=c.refs||[],e=r[0]&&resolveEdge(model,r[0]),e2=r[1]&&resolveEdge(model,r[1]),p=r[0]&&resolvePoint(model,r[0]),p2=r[1]&&resolvePoint(model,r[1]);
      if(c.type==='horizontal'&&e){const y=(e.a.y+e.b.y)/2;e.a.y=y;e.b.y=y;return true;}
      if(c.type==='vertical'&&e){const x=(e.a.x+e.b.x)/2;e.a.x=x;e.b.x=x;return true;}
      if(c.type==='fixedLength'&&e){let dx=e.b.x-e.a.x,dy=e.b.y-e.a.y,L=Math.hypot(dx,dy)||1;const mx=(e.a.x+e.b.x)/2,my=(e.a.y+e.b.y)/2;dx=dx/L*c.value/2;dy=dy/L*c.value/2;e.a.x=mx-dx;e.a.y=my-dy;e.b.x=mx+dx;e.b.y=my+dy;return true;}
      if(c.type==='distance'&&p&&p2){let dx=p2.x-p.x,dy=p2.y-p.y,L=Math.hypot(dx,dy)||1;const mx=(p.x+p2.x)/2,my=(p.y+p2.y)/2;dx=dx/L*c.value/2;dy=dy/L*c.value/2;p.x=mx-dx;p.y=my-dy;p2.x=mx+dx;p2.y=my+dy;return true;}
      if((c.type==='horizontalDistance'||c.type==='verticalDistance')&&p&&p2){const midX=(p.x+p2.x)/2,midY=(p.y+p2.y)/2;if(c.type==='horizontalDistance'){p.x=midX-c.value/2;p2.x=midX+c.value/2;}else{p.y=midY-c.value/2;p2.y=midY+c.value/2;}return true;}
      if((c.type==='radius'||c.type==='diameter')&&r[0]){const loop=resolveLoop(model,r[0]);if(loop?.geometry?.type==='circle'){loop.geometry.radius=c.type==='diameter'?c.value/2:c.value;const g=loop.geometry;loop.vertices.forEach((v,i)=>{const a=i/loop.vertices.length*Math.PI*2-Math.PI/2;v.x=g.center.x+g.radius*Math.cos(a);v.y=g.center.y+g.radius*Math.sin(a);});return true;}}
      if(c.type==='fixedPoint'&&p&&c.target){p.x=c.target.x;p.y=c.target.y;return true;}
      if(c.type==='fixed'&&e){e.a.fixedTarget=e.a.fixedTarget||{x:e.a.x,y:e.a.y};e.b.fixedTarget=e.b.fixedTarget||{x:e.b.x,y:e.b.y};e.a.x=e.a.fixedTarget.x;e.a.y=e.a.fixedTarget.y;e.b.x=e.b.fixedTarget.x;e.b.y=e.b.fixedTarget.y;return true;}
      if(c.type==='angle'&&e&&e2&&Number.isFinite(c.value)){const base=e,rot=e2,mid={x:(rot.a.x+rot.b.x)/2,y:(rot.a.y+rot.b.y)/2};const dx=base.b.x-base.a.x,dy=base.b.y-base.a.y,baseAngle=Math.atan2(dy,dx)+c.value*Math.PI/180,len=Math.hypot(rot.b.x-rot.a.x,rot.b.y-rot.a.y)/2;rot.a.x=mid.x-Math.cos(baseAngle)*len;rot.a.y=mid.y-Math.sin(baseAngle)*len;rot.b.x=mid.x+Math.cos(baseAngle)*len;rot.b.y=mid.y+Math.sin(baseAngle)*len;return true;}
      if(c.type==='midpoint'&&e&&p2){p2.x=(e.a.x+e.b.x)/2;p2.y=(e.a.y+e.b.y)/2;return true;}
      if(c.type==='concentric'&&r[0]&&r[1]){const a=resolveLoop(model,r[0]),b=resolveLoop(model,r[1]);if(a?.geometry?.type==='circle'&&b?.geometry?.type==='circle'){const mx=(a.geometry.center.x+b.geometry.center.x)/2,my=(a.geometry.center.y+b.geometry.center.y)/2;a.geometry.center.x=mx;a.geometry.center.y=my;b.geometry.center.x=mx;b.geometry.center.y=my;[a,b].forEach(loop=>{const g=loop.geometry;loop.vertices.forEach((v,i)=>{const ang=i/loop.vertices.length*Math.PI*2-Math.PI/2;v.x=g.center.x+g.radius*Math.cos(ang);v.y=g.center.y+g.radius*Math.sin(ang);});});return true;}}
      if((c.type==='parallel'||c.type==='perpendicular')&&e&&e2){const a=e.a,b=e.b,mid={x:(e2.a.x+e2.b.x)/2,y:(e2.a.y+e2.b.y)/2};let dx=b.x-a.x,dy=b.y-a.y,L=Math.hypot(dx,dy)||1;let ex=e2.b.x-e2.a.x,ey=e2.b.y-e2.a.y;if(c.type==='perpendicular'){const t=dx;dx=-dy;dy=t;}const el=Math.hypot(ex,ey)||1;ex=dx/el*L/2;ey=dy/el*L/2;e2.a.x=mid.x-ex;e2.a.y=mid.y-ey;e2.b.x=mid.x+ex;e2.b.y=mid.y+ey;return true;}
      return false;
    };
    let iterations=0,unsupported=[];
    for(;iterations<maxIterations;iterations++){let changed=false;for(const c of constraints){if(!apply(c)){unsupported.push(c.id);continue;}changed=true;}if(!changed)break;}
    const conflicts=[];let maxResidual=0;
    constraints.forEach(c=>{const r=Math.abs(residual(c));c.residual=Number.isFinite(r)?r:null;if(Number.isFinite(r)){maxResidual=Math.max(maxResidual,r);if(r>tolerance)conflicts.push(c.id);}});
    if(conflicts.length){
      const idMap=new Map();
      Object.entries(snapshot).forEach(([view,loops])=>loops.forEach(oldLoop=>{
        const live=(model.views[view]||[]).find(l=>l.id===oldLoop.id);if(!live)return;
        oldLoop.vertices.forEach(oldV=>{const liveV=live.vertices.find(v=>v.id===oldV.id);if(liveV){liveV.x=oldV.x;liveV.y=oldV.y;idMap.set(oldV.id,liveV);}});
      }));
      model.constraints=constraintSnapshot;model.dimensions=dimensionSnapshot;
      return {ok:false,reason:'约束冲突或不收敛',conflicts,unsupported:[...new Set(unsupported)],iterations,dof:Math.max(0,points.length*2-constraints.length),residual:maxResidual};
    }
    model.revision++;model.dependency=model.dependency||{edges:[]};model.dependency.lastSolve={iterations,dirtyLoops:[...affected],elapsedMs:0};
    evaluateDimensions(model);
    return {ok:true,conflicts:[],unsupported:[...new Set(unsupported)],iterations,dof:Math.max(0,points.length*2-constraints.length),residual:maxResidual};
  }
  function markDirty(model, loopId) {
    const start=performance.now(), seen=new Set([loopId]), queue=[loopId];
    while(queue.length){const id=queue.shift();for(const edge of model.dependency.edges||[]){if(edge.from===id&&!seen.has(edge.to)){seen.add(edge.to);queue.push(edge.to);}}}
    const affected=new Set([...seen].filter(id=>Object.values(model.views).flat().some(l=>l.id===id)));
    return {dirty:seen,loops:affected,elapsedMs:performance.now()-start};
  }
  function syncLoop(loopRec, loopArray) { if(loopRec && loopArray)loopRec.vertices.forEach((v,i)=>{if(loopArray[i]){v.x=loopArray[i][0];v.y=loopArray[i][1];}}); }
  function exportState(model) { return copy(model); }
  global.ParametricSketch={createModel,migrate,attachLoop,loopRecord,pointRef,edgeRef,loopRef,resolvePoint,resolveEdge,resolveLoop,addConstraint,addDimension,setDimensionValue,setDimensionStatus,evaluateDimensions,solve,markDirty,syncLoop,exportState};
})(window);
