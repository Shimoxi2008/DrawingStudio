/* 草图几何运算：纯函数，无 DOM 依赖，可在 Node 中单测。
   所有环都是闭合折线 [[x,y],...]，约定不重复首点。 */
(function(root){
  'use strict';
  const EPS = 1e-9;
  const sub = (a,b)=>[a[0]-b[0],a[1]-b[1]];
  const len = v=>Math.hypot(v[0],v[1]);
  const norm = v=>{const l=len(v)||1;return [v[0]/l,v[1]/l];};
  const dot = (a,b)=>a[0]*b[0]+a[1]*b[1];
  const clamp = (v,lo,hi)=>Math.max(lo,Math.min(hi,v));

  function signedArea(loop){
    let a=0;
    for(let i=0,j=loop.length-1;i<loop.length;j=i++) a+=loop[j][0]*loop[i][1]-loop[i][0]*loop[j][1];
    return a/2;
  }
  function centroid(loop){
    let x=0,y=0;loop.forEach(p=>{x+=p[0];y+=p[1];});
    return [x/loop.length,y/loop.length];
  }
  function dedupe(loop,eps=0.35){
    const out=[];
    loop.forEach(p=>{
      if(!out.length) { out.push([p[0],p[1]]); return; }
      const q=out[out.length-1];
      if(Math.hypot(p[0]-q[0],p[1]-q[1])>eps) out.push([p[0],p[1]]);
    });
    if(out.length>1){
      const a=out[0],b=out[out.length-1];
      if(Math.hypot(a[0]-b[0],a[1]-b[1])<=eps) out.pop();
    }
    return out.length>=3?out:null;
  }

  /* 倒角：把第 i 个顶点削成一条斜边。d 为沿两条邻边的退让距离。 */
  function chamferLoop(loop,i,d){
    const n=loop.length; if(n<3||!Number.isFinite(d)||d<=0) return null;
    const p=loop[i],a=loop[(i-1+n)%n],b=loop[(i+1)%n];
    const ua=norm(sub(a,p)),ub=norm(sub(b,p));
    const da=len(sub(a,p)),db=len(sub(b,p));
    const d1=Math.min(d,da*0.45),d2=Math.min(d,db*0.45);
    if(d1<=EPS||d2<=EPS) return null;
    const q1=[p[0]+ua[0]*d1,p[1]+ua[1]*d1];
    const q2=[p[0]+ub[0]*d2,p[1]+ub[1]*d2];
    if(Math.hypot(q1[0]-q2[0],q1[1]-q2[1])<=EPS) return null;
    const out=loop.map(p2=>p2.slice());
    out.splice(i,1,q1,q2);
    return out;
  }

  /* 圆角：把第 i 个顶点替换成半径 r 的圆弧近似（seg 段）。 */
  function filletLoop(loop,i,r,seg=8){
    const n=loop.length; if(n<3||!Number.isFinite(r)||r<=0) return null;
    const p=loop[i],a=loop[(i-1+n)%n],b=loop[(i+1)%n];
    const ua=norm(sub(a,p)),ub=norm(sub(b,p));
    const ang=Math.acos(clamp(dot(ua,ub),-1,1));
    if(!Number.isFinite(ang)||ang<1e-4||ang>Math.PI-1e-4) return null;
    const half=ang/2, tanH=Math.tan(half);
    if(tanH<=EPS) return null;
    const maxT=Math.min(len(sub(a,p)),len(sub(b,p)))*0.49;
    const t=Math.min(r/tanH,maxT);
    if(t<=EPS) return null;
    const rr=t*tanH;
    const q1=[p[0]+ua[0]*t,p[1]+ua[1]*t];
    const q2=[p[0]+ub[0]*t,p[1]+ub[1]*t];
    const bis=norm([ua[0]+ub[0],ua[1]+ub[1]]);
    const dCenter=rr/Math.max(Math.sin(half),1e-6);
    const c=[p[0]+bis[0]*dCenter,p[1]+bis[1]*dCenter];
    let a0=Math.atan2(q1[1]-c[1],q1[0]-c[0]);
    let a1=Math.atan2(q2[1]-c[1],q2[0]-c[0]);
    let sweep=a1-a0;
    while(sweep>Math.PI) sweep-=Math.PI*2;
    while(sweep<-Math.PI) sweep+=Math.PI*2;
    const steps=Math.max(2,Math.round(seg));
    const arc=[];
    for(let k=0;k<=steps;k++){
      const ang2=a0+sweep*(k/steps);
      arc.push([c[0]+Math.cos(ang2)*rr,c[1]+Math.sin(ang2)*rr]);
    }
    const out=loop.map(p2=>p2.slice());
    out.splice(i,1,...arc);
    const cleaned=dedupe(out,0.2);
    return cleaned;
  }

  /* 修剪（删除选中边）：去掉该边两端点，相邻两边自动连成一条。至少保留 3 点。 */
  function trimEdge(loop,i){
    const n=loop.length; if(n<5) return null;
    const drop=new Set([i,(i+1)%n]);
    const out=loop.filter((_,k)=>!drop.has(k)).map(p=>p.slice());
    return out.length>=3?out:null;
  }

  /* 延伸：选中边两端沿该边方向外推 d，相邻边随之调整。 */
  function extendEdge(loop,i,d){
    const n=loop.length; if(!Number.isFinite(d)||d<=0) return null;
    const a=loop[i],b=loop[(i+1)%n];
    const u=norm(sub(b,a));
    const out=loop.map(p=>p.slice());
    out[i]=[a[0]-u[0]*d,a[1]-u[1]*d];
    out[(i+1)%n]=[b[0]+u[0]*d,b[1]+u[1]*d];
    return out;
  }

  /* 偏移：正数向外、负数向内。按顶点角平分线推进，大角处自动限幅。 */
  function offsetLoop(loop,d){
    const n=loop.length; if(n<3||!Number.isFinite(d)||d===0) return null;
    const sgn=signedArea(loop)>0?1:-1;      // CCW 为正
    const out=[];
    for(let i=0;i<n;i++){
      const prev=loop[(i-1+n)%n],p=loop[i],next=loop[(i+1)%n];
      const u=norm(sub(p,prev)),v=norm(sub(next,p));
      // CCW 时向内法线为左法线 (-y, x)
      const n1=[-u[1],u[0]],n2=[-v[1],v[0]];
      let bis=[n1[0]+n2[0],n1[1]+n2[1]];
      const bl=len(bis);
      if(bl<1e-7){
        out.push([p[0]+n1[0]*(-d*sgn),p[1]+n1[1]*(-d*sgn)]);
        continue;
      }
      bis=[bis[0]/bl,bis[1]/bl];
      const cosHalf=Math.sqrt(Math.max(0.05,(1+dot(n1,n2))/2));
      const step=d*sgn/Math.max(cosHalf,0.22);
      out.push([p[0]-bis[0]*step,p[1]-bis[1]*step]);
    }
    return dedupe(out,0.2);
  }

  /* 镜像：axis='v' 关于竖直线 x=pos，axis='h' 关于水平线 y=pos。 */
  function mirrorLoop(loop,axis,pos=0){
    const out=loop.map(p=>axis==='h'?[p[0],2*pos-p[1]]:[2*pos-p[0],p[1]]);
    return signedArea(out)===signedArea(loop)?out.reverse():out;
  }

  /* 阵列：linear 用 dx/dy 平移；circular 绕 (cx,cy) 旋转，含本体共 count 份。 */
  function arrayLoop(loop,opts={}){
    const count=Math.max(1,Math.floor(opts.count||1));
    if(count===1) return [loop.map(p=>p.slice())];
    const out=[];
    if(opts.mode==='circular'){
      const cx=opts.cx||0,cy=opts.cy||0,total=opts.sweep||Math.PI*2;
      for(let k=0;k<count;k++){
        const t=total*(k/count),ct=Math.cos(t),st=Math.sin(t);
        out.push(loop.map(p=>{
          const x=p[0]-cx,y=p[1]-cy;
          return [cx+x*ct-y*st,cy+x*st+y*ct];
        }));
      }
    } else {
      const dx=opts.dx||0,dy=opts.dy||0;
      for(let k=0;k<count;k++) out.push(loop.map(p=>[p[0]+dx*k,p[1]+dy*k]));
    }
    return out;
  }

  /* 圆弧离散：中心 (cx,cy)、半径 r、从 a0 到 a1（弧度）。 */
  function arcPoints(cx,cy,r,a0,a1,seg=24){
    const steps=Math.max(2,Math.round(seg));
    let sweep=a1-a0;
    const out=[];
    for(let k=0;k<=steps;k++){
      const a=a0+sweep*(k/steps);
      out.push([cx+Math.cos(a)*r,cy+Math.sin(a)*r]);
    }
    return out;
  }

  /* 三点圆弧：起点、经过点、终点 → 圆心与半径。共线返回 null。 */
  function arcFrom3Points(p1,p2,p3){
    const ax=p1[0],ay=p1[1],bx=p2[0],by=p2[1],cx=p3[0],cy=p3[1];
    const d=2*(ax*(by-cy)+bx*(cy-ay)+cx*(ay-by));
    if(Math.abs(d)<1e-9) return null;
    const ux=((ax*ax+ay*ay)*(by-cy)+(bx*bx+by*by)*(cy-ay)+(cx*cx+cy*cy)*(ay-by))/d;
    const uy=((ax*ax+ay*ay)*(cx-bx)+(bx*bx+by*by)*(ax-cx)+(cx*cx+cy*cy)*(bx-ax))/d;
    const r=Math.hypot(ax-ux,ay-uy);
    return {center:[ux,uy],r};
  }

  /* 吸附：网格 → 已有端点 → 水平/竖直对齐。返回吸附后的点与命中类型。 */
  function snapPoint(x,y,ctx={}){
    const tol=ctx.tolerance??3.2, grid=ctx.grid??5;
    let best=null,bestD=tol;
    (ctx.vertices||[]).forEach(v=>{
      const d=Math.hypot(v[0]-x,v[1]-y);
      if(d<bestD){bestD=d;best={x:v[0],y:v[1],type:'vertex'};}
    });
    if(best) return best;
    if(ctx.last && Math.abs(ctx.last[1]-y)<tol) return {x,y:ctx.last[1],type:'axis-h'};
    if(ctx.last && Math.abs(ctx.last[0]-x)<tol) return {x:ctx.last[0],y,type:'axis-v'};
    if(grid>0){
      const gx=Math.round(x/grid)*grid, gy=Math.round(y/grid)*grid;
      if(Math.hypot(gx-x,gy-y)<tol*0.6) return {x:gx,y:gy,type:'grid'};
    }
    return {x,y,type:'free'};
  }

  /* 自动闭合：终点距起点小于阈值即视为闭合。 */
  function shouldClose(pts,tol=4.5){
    if(!pts||pts.length<3) return false;
    const a=pts[0],b=pts[pts.length-1];
    return Math.hypot(a[0]-b[0],a[1]-b[1])<=tol;
  }

  const api={signedArea,centroid,dedupe,chamferLoop,filletLoop,trimEdge,extendEdge,offsetLoop,mirrorLoop,arrayLoop,arcPoints,arcFrom3Points,snapPoint,shouldClose};
  if(typeof module==='object'&&module.exports) module.exports=api; else root.SketchOps=api;
})(typeof window==='object'?window:globalThis);
