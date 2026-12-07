/* ============================================================
   importer.js — 本地几何文件与图片轮廓导入
   支持 STL(binary/ASCII)、OBJ(tri/quad/ngon)、PNG/JPEG/WebP
   ============================================================ */
(function (global) {
  'use strict';

  function parseUnitScale(text, fallback = 1) {
    const s = String(text || '').toLowerCase();
    const standardExtras=s.match(/"?(unit|units)"?\s*:\s*"?(mm|millimeters?|cm|centimeters?|m|meters?|in(?:ch(?:es)?)?|ft|feet)"?/i);
    if (standardExtras) {
      const token=standardExtras[2].toLowerCase();
      const table={mm:1,millimeter:1,millimeters:1,cm:10,centimeter:10,centimeters:10,m:1000,meter:1000,meters:1000,in:25.4,inch:25.4,inches:25.4,ft:304.8,feet:304.8};
      return {scale:table[token]||fallback,unit:token,explicit:true};
    }
    const m = s.match(/(?:units?|unit|scale)\s*[:=]\s*(mm|millimeters?|cm|centimeters?|m|meters?|in(?:ch(?:es)?)?|ft|feet|\d+(?:\.\d+)?)/i);
    if (!m) return { scale: fallback, unit: null, explicit: false };
    const token = m[1].toLowerCase();
    const table = { mm:1, millimeter:1, millimeters:1, cm:10, centimeter:10, centimeters:10, m:1000, meter:1000, meters:1000, in:25.4, inch:25.4, inches:25.4, ft:304.8, feet:304.8 };
    if (table[token]) return { scale: table[token], unit: token, explicit: true };
    const n = Number(token);
    return Number.isFinite(n) && n > 0 ? { scale:n, unit:'scale', explicit:true } : { scale:fallback, unit:null, explicit:false };
  }

  function parseDimensionAnnotations(text) {
    const result=[];
    const src=String(text||'');
    const triples=src.match(/\b\d+(?:\.\d+)?\s*[x×]\s*\d+(?:\.\d+)?(?:\s*[x×]\s*\d+(?:\.\d+)?)?\s*(?:mm|毫米|cm|厘米|m|米|in|inch|英寸)?\b/gi)||[];
    for(const raw of triples){
      const nums=(raw.match(/\d+(?:\.\d+)?/g)||[]).map(Number);if(nums.length<2)continue;
      const um=(raw.match(/(mm|毫米|cm|厘米|m|米|in|inch|英寸)/i)||[])[1]||'mm';
      const u=um.toLowerCase(),factor=({mm:1,'毫米':1,cm:10,'厘米':10,m:1000,'米':1000,in:25.4,inch:25.4,'英寸':25.4})[u]||1;
      ['length','width','height'].slice(0,nums.length).forEach((label,i)=>result.push({valueMm:nums[i]*factor,label,raw,unit:um}));
      if(result.length>=12) return result.slice(0,12);
    }
    // Recognize explicit engineering dimensions, including common Chinese labels and diameter notation.
    const re=/(长|宽|高|length|width|height|dia(?:meter)?|直径|⌀|φ|ø)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米|m|米|in|inch|英寸)?/gi;
    let m;
    while((m=re.exec(src))){
      const value=Number(m[2]); if(!Number.isFinite(value)||value<=0)continue;
      const unit=(m[3]||'mm').toLowerCase();
      const factor=({mm:1,'毫米':1,cm:10,'厘米':10,m:1000,'米':1000,in:25.4,inch:25.4,'英寸':25.4})[unit]||1;
      const rawLabel=(m[1]||'').toLowerCase();
      const axis=/高|height/.test(rawLabel)?'height':/宽|width/.test(rawLabel)?'width':/长|length/.test(rawLabel)?'length':/dia|直径|⌀|φ|ø/.test(rawLabel)?'diameter':'unknown';
      result.push({valueMm:value*factor,label:axis,raw:m[0].trim(),unit:m[3]||'mm'});
      if(result.length>=12)break;
    }
    return result;
  }

  async function detectImageDimensions(image) {
    if (typeof global.TextDetector !== 'function') return { supported:false, dimensions:[] };
    try {
      const detector = new global.TextDetector();
      const hits = await detector.detect(image);
      const text = hits.map(x=>x.rawValue||'').join(' ');
      return { supported:true, dimensions:parseDimensionAnnotations(text), text };
    } catch (_) { return { supported:false, dimensions:[] }; }
  }

  function scaleContourByDimensions(contours, detected, fallbackWidth) {
    const outer=contours && contours[0];
    if(!outer||outer.length<3) throw new Error('轮廓点不足');
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    contours.forEach(loop=>loop.forEach(p=>{minX=Math.min(minX,p[0]);maxX=Math.max(maxX,p[0]);minY=Math.min(minY,p[1]);maxY=Math.max(maxY,p[1]);}));
    const pxW=maxX-minX,pxH=maxY-minY;if(pxW<=0||pxH<=0)throw new Error('图片轮廓没有有效宽高');
    const byLabel=label=>detected?.find(d=>d.label===label)?.valueMm;
    const knownW=byLabel('width')||byLabel('length')||fallbackWidth;
    const knownH=byLabel('height');
    const sx=knownW/pxW,sy=knownH?knownH/pxH:sx;
    return {contours:contours.map(loop=>loop.map(([x,y])=>[(x-minX)*sx,(y-minY)*sy])),widthMm:pxW*sx,heightMm:pxH*sy,source:knownH?'图中标注宽高':'图中标注宽度/工具栏宽度与像素比例'};
  }

  function parseSTL(buffer) {
    const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    if (bytes.length < 15) throw new Error('STL 文件太小或已损坏');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = bytes.length >= 84 ? dv.getUint32(80, true) : 0;
    const isBinary = count > 0 && 84 + count * 50 <= bytes.length;
    const positions = [];
    const indices = [];

    if (isBinary) {
      const header = new TextDecoder().decode(bytes.subarray(0, 80));
      const unit = parseUnitScale(header, 1);
      if (count > 300000) throw new Error('STL 超过 30 万三角面，请先简化模型');
      let off = 84;
      for (let i = 0; i < count; i++, off += 50) {
        for (let v = 0; v < 3; v++) {
          const p = off + 12 + v * 12;
          indices.push(positions.length / 3);
          positions.push(dv.getFloat32(p, true), dv.getFloat32(p + 4, true), dv.getFloat32(p + 8, true));
        }
      }
      return { positions, indices, format: 'STL（二进制）', unitScale:unit.scale, unitExplicit:unit.explicit, unit:unit.unit, dimensions:parseDimensionAnnotations(header) };
    }

    const text = new TextDecoder().decode(bytes);
    const unit = parseUnitScale(text, 1);
    const vertexRe = /\bvertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/gi;
    let m, tri = [];
    while ((m = vertexRe.exec(text))) {
      tri.push([+m[1], +m[2], +m[3]]);
      if (tri.length === 3) {
        tri.forEach(p => { indices.push(positions.length / 3); positions.push(...p); });
        tri = [];
        if (indices.length / 3 > 300000) throw new Error('STL 超过 30 万三角面，请先简化模型');
      }
    }
    if (!indices.length) throw new Error('未识别到 STL 三角面');
    return { positions, indices, format: 'STL（文本）', unitScale:unit.scale, unitExplicit:unit.explicit, unit:unit.unit, dimensions:parseDimensionAnnotations(text) };
  }

  async function parseGLB(buffer) {
    const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    if (bytes.length < 20) throw new Error('GLB 文件太小');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2) throw new Error('GLB 魔数或版本错误');
    const declared = dv.getUint32(8, true);
    if (declared > bytes.length || declared < 20) throw new Error('GLB 长度字段无效');
    let json = null, bin = null, off = 12;
    while (off + 8 <= declared) {
      const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true); off += 8;
      if (off + len > declared) throw new Error('GLB chunk 越界');
      const chunk = bytes.subarray(off, off + len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk).replace(/\\0+$/, '').trim());
      else if (type === 0x004e4942) bin = chunk;
      off += len;
    }
    if (!json || !bin) throw new Error('GLB 缺 JSON 或 BIN 数据块');
    const metaText = JSON.stringify({asset:json.asset?.extras||{},scene:json.scenes?.[json.scene||0]?.extras||{}});
    const taggedUnit=parseUnitScale(metaText,1000); // glTF 长度坐标标准单位为米，显式 unit tag 可覆盖
    const unit={...taggedUnit,scale:taggedUnit.explicit?taggedUnit.scale:1000,unit:taggedUnit.unit||'m→mm',explicit:true};
    const componentInfo = {5120:[1,'getInt8'],5121:[1,'getUint8'],5122:[2,'getInt16'],5123:[2,'getUint16'],5125:[4,'getUint32'],5126:[4,'getFloat32']};
    const countComp = {SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16};
    const readAccessor = ai => {
      const a=json.accessors?.[ai], bv=json.bufferViews?.[a?.bufferView];
      if (!a || !bv || bv.buffer !== 0) throw new Error('GLB accessor/bufferView 引用无效');
      const ci=componentInfo[a.componentType], nc=countComp[a.type];
      if (!ci || !nc) throw new Error('GLB 使用了不支持的 accessor 类型');
      const stride=bv.byteStride||ci[0]*nc, start=(bv.byteOffset||0)+(a.byteOffset||0), out=new Array(a.count*nc);
      for(let i=0;i<a.count;i++) for(let c=0;c<nc;c++){
        const p=start+i*stride+c*ci[0];
        if(p+ci[0]>bin.length) throw new Error('GLB accessor 越界');
        out[i*nc+c]=dv[ci[1]](12+p,true);
      }
      return out;
    };
    const posOut=[], idxOut=[];
    const identity=new THREE.Matrix4();
    const nodeMatrix=node=>{
      if(node.matrix) return new THREE.Matrix4().fromArray(node.matrix);
      const t=node.translation||[0,0,0], r=node.rotation||[0,0,0,1], s=node.scale||[1,1,1];
      return new THREE.Matrix4().compose(new THREE.Vector3(...t),new THREE.Quaternion(r[0],r[1],r[2],r[3]),new THREE.Vector3(...s));
    };
    const walk=(ni,parent,stack)=>{
      if(stack.has(ni)) throw new Error('GLB 节点层级出现循环');
      const n=json.nodes?.[ni]; if(!n) throw new Error('GLB node 索引无效');
      const world=parent.clone().multiply(nodeMatrix(n));
      if(n.mesh!==undefined){
        const mesh=json.meshes?.[n.mesh]; if(!mesh) throw new Error('GLB mesh 索引无效');
        for(const prim of mesh.primitives||[]){
          if(prim.mode!==undefined&&prim.mode!==4) throw new Error('仅支持 GLB 三角形网格（mode=4）');
          if(prim.attributes?.POSITION===undefined) continue;
          const v=readAccessor(prim.attributes.POSITION);
          let ids=prim.indices===undefined?Array.from({length:v.length/3},(_,i)=>i):readAccessor(prim.indices);
          const base=posOut.length/3;
          for(let i=0;i<v.length;i+=3){const p=new THREE.Vector3(v[i],v[i+1],v[i+2]).applyMatrix4(world);posOut.push(p.x,p.y,p.z);}
          if(ids.length%3) throw new Error('GLB 面索引数量不是 3 的倍数');
          ids.forEach(i=>idxOut.push(base+i));
        }
      }
      const next=new Set(stack);next.add(ni);
      (n.children||[]).forEach(child=>walk(child,world,next));
    };
    const scene=json.scenes?.[json.scene||0];
    if(!scene) throw new Error('GLB 没有活动 scene');
    scene.nodes.forEach(i=>walk(i,identity,new Set()));
    if(!posOut.length||!idxOut.length) throw new Error('GLB 没有可导入的三角网格');
    if(idxOut.length/3>300000) throw new Error('GLB 超过 30 万三角面，请先简化模型');
    return {positions:posOut,indices:idxOut,format:'GLB 2.0',unitScale:unit.scale,unitExplicit:true,unit:unit.unit||'m→mm'};
  }

  async function parseGLTF(file, baseURL) {
    let json;
    if (file.name.toLowerCase().endsWith('.gltf')) json = JSON.parse(await file.text());
    else throw new Error('GLTF 需要外部 .bin / 图片资源；当前只直接支持单文件 GLB 2.0');
    const loadURI = async uri => {
      if (/^data:/i.test(uri)) {
        const m = uri.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
        if (!m) throw new Error('GLTF data URI 无效');
        const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
        const out = new Uint8Array(raw.length); for (let i=0;i<raw.length;i++) out[i]=raw.charCodeAt(i); return out;
      }
      const response = await fetch(new URL(uri, baseURL));
      if (!response.ok) throw new Error('无法读取 GLTF 外部资源：' + uri);
      return new Uint8Array(await response.arrayBuffer());
    };
    const buffers = await Promise.all((json.buffers||[]).map(b=>loadURI(b.uri)));
    const posOut=[], idxOut=[];
    const comp={5120:[1,'getInt8'],5121:[1,'getUint8'],5122:[2,'getInt16'],5123:[2,'getUint16'],5125:[4,'getUint32'],5126:[4,'getFloat32']};
    const ncomp={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16};
    const read=ai=>{
      const a=json.accessors?.[ai],bv=json.bufferViews?.[a?.bufferView],ci=comp[a?.componentType],nc=ncomp[a?.type];
      if(!a||!bv||!ci||!nc) throw new Error('GLTF accessor 引用或数据类型无效');
      const bytes=buffers[bv.buffer]; if(!bytes) throw new Error('GLTF buffer 索引无效');
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),stride=bv.byteStride||ci[0]*nc,start=(bv.byteOffset||0)+(a.byteOffset||0),out=[];
      for(let i=0;i<a.count;i++)for(let c=0;c<nc;c++){const p=start+i*stride+c*ci[0];if(p+ci[0]>bytes.length)throw new Error('GLTF accessor 越界');out.push(view[ci[1]](p,true));}
      return out;
    };
    const nodeMat=n=>n.matrix?new THREE.Matrix4().fromArray(n.matrix):new THREE.Matrix4().compose(new THREE.Vector3(...(n.translation||[0,0,0])),new THREE.Quaternion(...(n.rotation||[0,0,0,1])),new THREE.Vector3(...(n.scale||[1,1,1])));
    const walk=(ni,parent,stack)=>{
      if(stack.has(ni))throw new Error('GLTF 节点层级存在循环');const n=json.nodes?.[ni];if(!n)throw new Error('GLTF node 索引无效');const world=parent.clone().multiply(nodeMat(n));
      if(n.mesh!==undefined){const m=json.meshes?.[n.mesh];if(!m)throw new Error('GLTF mesh 索引无效');for(const p of m.primitives||[]){if(p.mode!==undefined&&p.mode!==4)throw new Error('仅支持 GLTF triangle primitives');if(p.attributes?.POSITION===undefined)continue;const verts=read(p.attributes.POSITION),base=posOut.length/3;for(let i=0;i<verts.length;i+=3){const v=new THREE.Vector3(verts[i],verts[i+1],verts[i+2]).applyMatrix4(world);posOut.push(v.x,v.y,v.z);}const ids=p.indices===undefined?Array.from({length:verts.length/3},(_,i)=>i):read(p.indices);if(ids.length%3)throw new Error('GLTF 索引数不是 3 的倍数');ids.forEach(i=>idxOut.push(base+i));}}
      const next=new Set(stack);next.add(ni);(n.children||[]).forEach(c=>walk(c,world,next));
    };
    const scene=json.scenes?.[json.scene||0];if(!scene)throw new Error('GLTF 没有活动 scene');scene.nodes.forEach(n=>walk(n,new THREE.Matrix4(),new Set()));
    if(!posOut.length||!idxOut.length)throw new Error('GLTF 没有三角网格');if(idxOut.length/3>300000)throw new Error('GLTF 超过 30 万三角面，请先简化');
    return {positions:posOut,indices:idxOut,format:'glTF 2.0'};
  }

  function triangulateOBJFace(refs, vertices) {
    if (refs.length === 3) return [refs[0], refs[1], refs[2]];
    let nx=0,ny=0,nz=0;
    for(let i=0;i<refs.length;i++){
      const a=refs[i]*3,b=refs[(i+1)%refs.length]*3;
      const ax=vertices[a],ay=vertices[a+1],az=vertices[a+2],bx=vertices[b],by=vertices[b+1],bz=vertices[b+2];
      nx+=(ay-by)*(az+bz);ny+=(az-bz)*(ax+bx);nz+=(ax-bx)*(ay+by);
    }
    const an=[Math.abs(nx),Math.abs(ny),Math.abs(nz)];
    const drop=an[0]>an[1]&&an[0]>an[2]?0:an[1]>an[2]?1:2;
    const pt=i=>{const k=refs[i]*3;return drop===0?[vertices[k+1],vertices[k+2]]:drop===1?[vertices[k],vertices[k+2]]:[vertices[k],vertices[k+1]];};
    const pts=refs.map((_,i)=>pt(i));
    let area=0;for(let i=0;i<pts.length;i++){const a=pts[i],b=pts[(i+1)%pts.length];area+=a[0]*b[1]-b[0]*a[1];}
    if(Math.abs(area)<1e-10) throw new Error('OBJ 面投影面积接近零');
    const sign=area>0?1:-1, ring=refs.map((_,i)=>i), out=[];
    const cross=(a,b,c)=>(pts[b][0]-pts[a][0])*(pts[c][1]-pts[b][1])-(pts[b][1]-pts[a][1])*(pts[c][0]-pts[b][0]);
    const inTri=(p,a,b,c)=>{
      const c1=(pts[b][0]-pts[a][0])*(pts[p][1]-pts[a][1])-(pts[b][1]-pts[a][1])*(pts[p][0]-pts[a][0]);
      const c2=(pts[c][0]-pts[b][0])*(pts[p][1]-pts[b][1])-(pts[c][1]-pts[b][1])*(pts[p][0]-pts[b][0]);
      const c3=(pts[a][0]-pts[c][0])*(pts[p][1]-pts[c][1])-(pts[a][1]-pts[c][1])*(pts[p][0]-pts[c][0]);
      return sign*c1>=-1e-9&&sign*c2>=-1e-9&&sign*c3>=-1e-9;
    };
    let guard=0;
    while(ring.length>3&&guard++<refs.length*refs.length){
      let found=false;
      for(let i=0;i<ring.length;i++){
        const a=ring[(i+ring.length-1)%ring.length],b=ring[i],c=ring[(i+1)%ring.length];
        if(sign*cross(a,b,c)<=1e-10)continue;
        if(ring.some(p=>p!==a&&p!==b&&p!==c&&inTri(p,a,b,c)))continue;
        out.push(refs[a],refs[b],refs[c]);ring.splice(i,1);found=true;break;
      }
      if(!found) throw new Error('OBJ 多边形无法可靠三角化；请检查自交/重复顶点');
    }
    if(ring.length===3)out.push(refs[ring[0]],refs[ring[1]],refs[ring[2]]);
    return out;
  }

  function parseOBJ(text) {
    const vertices = [], indices = [];
    const lines = text.split(/\r?\n/);
    const unit = parseUnitScale(text, 1);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line[0] === '#') continue;
      if (line.startsWith('v ')) {
        const p = line.slice(2).trim().split(/\s+/).map(Number);
        if (p.length < 3 || !p.slice(0, 3).every(Number.isFinite)) continue;
        vertices.push(p[0], p[1], p[2]);
      } else if (line.startsWith('f ')) {
        const refs = line.slice(2).trim().split(/\s+/).map(s => {
          const i = parseInt(s.split('/')[0], 10);
          return i < 0 ? vertices.length / 3 + i : i - 1;
        });
        if (refs.length < 3) continue;
        if (refs.some(i => !Number.isInteger(i) || i < 0 || i >= vertices.length / 3)) throw new Error('OBJ 面引用了未定义或越界顶点');
        indices.push(...triangulateOBJFace(refs, vertices));
        if (indices.length / 3 > 300000) throw new Error('OBJ 超过 30 万三角面，请先简化模型');
      }
    }
    if (!vertices.length || !indices.length) throw new Error('OBJ 里没有可用的 v 顶点和 f 面');
    return { positions: vertices, indices, format: 'OBJ', unitScale:unit.scale, unitExplicit:unit.explicit, unit:unit.unit, dimensions:parseDimensionAnnotations(text) };
  }

  // Marching edge loops on a binary silhouette mask, retaining the largest outer loop.
  function traceImage(image, threshold = 230, maxSide = 512, polarity = 'auto') {
    const w0 = image.naturalWidth || image.width, h0 = image.naturalHeight || image.height;
    if (!w0 || !h0) throw new Error('图片尺寸无效');
    const scale = Math.min(1, maxSide / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const mask = new Uint8Array(w * h);
    const th = Math.max(1, Math.min(254, threshold | 0));
    const lumAt = i => (rgba[i * 4] * 0.2126 + rgba[i * 4 + 1] * 0.7152 + rgba[i * 4 + 2] * 0.0722);
    const cornerIds = [0, w - 1, (h - 1) * w, h * w - 1];
    const opaqueCorners = cornerIds.filter(i => rgba[i * 4 + 3] > 32).map(lumAt);
    const bgLum = opaqueCorners.length ? opaqueCorners.reduce((a, b) => a + b, 0) / opaqueCorners.length : 255;
    const detectHoles = polarity.startsWith('holes-');
    const foreground = polarity.replace(/^holes-/, '');
    const darkOnLight = foreground === 'dark' || (foreground === 'auto' && bgLum > 145);
    for (let i = 0; i < mask.length; i++) {
      const lum = lumAt(i);
      mask[i] = rgba[i * 4 + 3] > 32 && (darkOnLight ? lum < th : lum > th) ? 1 : 0;
    }

    const edges = [];
    const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue;
      // Consistent clockwise edges around foreground pixels; shared edges cancel by omission.
      if (!on(x, y - 1)) edges.push([[x, y], [x + 1, y]]);
      if (!on(x + 1, y)) edges.push([[x + 1, y], [x + 1, y + 1]]);
      if (!on(x, y + 1)) edges.push([[x + 1, y + 1], [x, y + 1]]);
      if (!on(x - 1, y)) edges.push([[x, y + 1], [x, y]]);
    }
    if (!edges.length) throw new Error('阈值下没有识别到前景；提高阈值，或选用浅色纯背景图片');
    if (edges.length > 120000) throw new Error('图片轮廓过于复杂，请裁剪主体或降低分辨率');

    const key = p => `${p[0]},${p[1]}`;
    const from = new Map();
    edges.forEach((e, i) => {
      const k = key(e[0]);
      if (!from.has(k)) from.set(k, []);
      from.get(k).push(i);
    });
    const used = new Uint8Array(edges.length), loops = [];
    for (let seed = 0; seed < edges.length; seed++) {
      if (used[seed]) continue;
      const loop = [], start = edges[seed][0];
      let ei = seed, guard = 0;
      while (!used[ei] && guard++ <= edges.length) {
        used[ei] = 1;
        const e = edges[ei];
        loop.push(e[0]);
        const endKey = key(e[1]);
        if (endKey === key(start)) break;
        const cand = (from.get(endKey) || []).find(i => !used[i]);
        if (cand === undefined) break;
        ei = cand;
      }
      if (loop.length >= 8 && key(edges[ei]?.[1] || []) === key(start)) loops.push(loop);
    }
    if (!loops.length) throw new Error('没有形成闭合轮廓；请使用背景干净、主体完整的图片');
    const area = loop => Math.abs(loop.reduce((a, p, i) => {
      const q = loop[(i + 1) % loop.length]; return a + p[0] * q[1] - q[0] * p[1];
    }, 0)) / 2;
    // 可选保留内部孔：仅保留落在最大外轮廓内且面积足够大的闭合轮廓。
    loops.sort((a, b) => area(b) - area(a));
    const outerArea = area(loops[0]);
    const inside = (p, poly) => {
      let yes = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j];
        if (((a[1] > p[1]) !== (b[1] > p[1])) && p[0] < (b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) yes = !yes;
      }
      return yes;
    };
    const selectedLoops = detectHoles
      ? loops.filter((l, i) => i === 0 || (area(l) > outerArea * 0.002 && inside(l[0], loops[0])))
      : [loops[0]];
    const outer = selectedLoops[0];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    outer.forEach(p => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });

    const simplify = source => {
      let points = [];
      for (let i = 0; i < source.length; i++) {
        const a = source[(i + source.length - 1) % source.length], b = source[i], c = source[(i + 1) % source.length];
        const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        if (Math.abs(cross) > 0.15) points.push(b);
      }
      points = points.length >= 3 ? points : source;
      if (points.length > 700) {
        const step = points.length / 700;
        points = Array.from({ length: 700 }, (_, i) => points[Math.floor(i * step)]);
      }
      return points.map(p => [p[0] - minX, maxY - p[1]]);
    };
    const contours = selectedLoops.map(simplify);
    return { contour: contours[0], contours, pixelWidth: maxX - minX, pixelHeight: maxY - minY, sourceWidth: w0, sourceHeight: h0, loops: contours.length };
  }

  global.ModelImporter = { parseSTL, parseOBJ, parseGLB, parseGLTF, traceImage, parseDimensionAnnotations, detectImageDimensions, scaleContourByDimensions, parseUnitScale };
})(window);
