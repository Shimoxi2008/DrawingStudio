/* .drawing 项目文件：序列化、版本迁移、最近项目、自动备份。
   纯逻辑（不碰 DOM），存储通过注入的 storage 适配器。 */
(function (root) {
  'use strict';

  const FORMAT = 'drawing-studio-project';
  const VERSION = 3;

  /* 版本历史：
       1  最初版本：只有 objects（几何+变换），无特征树/图纸/单位
       2  增加 featureTree、drawingState、units、source、sections
       3  增加 mesh（局部坐标网格）：导入件/布尔结果等无特征树的对象不再存盘丢失；
          有特征树的对象也存一份网格作为重算失败时的兜底
  */
  const MIGRATIONS = {
    1: function (doc) {
      // v1 → v2：补齐缺失字段
      doc.drawingState = doc.drawingState || {
        projection: 'first', sheet: 'A4', frame: true, title: '', scale: 'fit',
        drawingNo: '', material: '', drawnBy: '', date: '', checkedBy: '', sheetIndex: '1/1',
        frontDir: '-z', side: 'left', mirror: false, slotAssign: null
      };
      doc.units = doc.units || { length: 'mm', scale: 1 };
      (doc.objects || []).forEach(function (o) {
        o.featureTree = o.featureTree || null;
        o.source = o.source || { format: 'manual', importedAt: null };
        o.sections = o.sections || [];
      });
      return doc;
    },
    2: function (doc) {
      // v2 → v3：旧文件没有网格数据，补 null（载入时仍按特征树重建）
      (doc.objects || []).forEach(function (o) {
        o.mesh = o.mesh || null;
      });
      return doc;
    }
  };

  function migrate(doc) {
    if (!doc || doc.format !== FORMAT) throw new Error('不是有效的 .drawing 项目文件');
    let v = Number(doc.version) || 1;
    if (v > VERSION) {
      throw new Error('项目由更新版本（v' + v + '）创建，当前仅支持 v' + VERSION + '；请升级软件');
    }
    let cur = doc;
    while (v < VERSION) {
      const fn = MIGRATIONS[v];
      if (!fn) throw new Error('缺少 v' + v + ' → v' + (v + 1) + ' 的迁移规则');
      cur = fn(cur);
      v++;
      cur.version = v;
    }
    return cur;
  }

  /* 构造项目文档
     state: { objects[], activeId, drawingState, viewOpts, unit, appVersion, createdAt } */
  function build(state) {
    const now = new Date().toISOString();
    return {
      format: FORMAT,
      version: VERSION,
      appVersion: state.appVersion || '1.0.0',
      createdAt: state.createdAt || now,
      savedAt: now,
      units: state.units || { length: 'mm', scale: 1 },
      drawingState: state.drawingState || null,
      viewOpts: state.viewOpts || null,
      activeId: state.activeId || null,
      objects: (state.objects || []).map(function (o) {
        return {
          id: o.id,
          kind: o.kind,
          name: o.name,
          params: o.params || {},
          visible: o.visible !== false,
          locked: !!o.locked,
          isResult: !!o.isResult,
          transform: o.transform,
          featureTree: o.featureTree || null,
          mesh: o.mesh || null,
          source: o.source || { format: 'manual', importedAt: null },
          sections: o.sections || [],
          meshMemento: o.meshMemento || null
        };
      }),
      stats: state.stats || null
    };
  }

  /* 校验：迁移后检查必备结构，返回问题列表（空数组表示通过） */
  function validate(doc) {
    const issues = [];
    if (!doc || doc.format !== FORMAT) { issues.push('缺少 format 标记'); return issues; }
    if (!Array.isArray(doc.objects)) issues.push('objects 不是数组');
    (doc.objects || []).forEach(function (o, i) {
      if (!o.id) issues.push('第 ' + (i + 1) + ' 个对象缺少 id');
      if (!o.kind) issues.push('第 ' + (i + 1) + ' 个对象缺少 kind');
      if (o.transform && !Array.isArray(o.transform.position)) issues.push('对象 ' + o.id + ' 的 transform.position 无效');
      if (o.featureTree && !o.featureTree.base) issues.push('对象 ' + o.id + ' 的特征树缺少 base');
      if (o.mesh) {
        const p = o.mesh.positions, ix = o.mesh.indices;
        if (!Array.isArray(p) || !Array.isArray(ix) || p.length % 3 || ix.length % 3) {
          issues.push('对象 ' + o.id + ' 的 mesh 数据无效');
        } else if (ix.some(function (v) { return v < 0 || v >= p.length / 3; })) {
          issues.push('对象 ' + o.id + ' 的 mesh 索引越界');
        }
      }
    });
    if (doc.drawingState && doc.drawingState.projection && ['first', 'third'].indexOf(doc.drawingState.projection) < 0) {
      issues.push('drawingState.projection 取值非法');
    }
    return issues;
  }

  /* ---------- 最近项目 ---------- */
  const RECENT_KEY = 'drawing-studio:recent';
  const BACKUP_KEY = 'drawing-studio:backup';

  function recentList(storage, limit) {
    try {
      const raw = storage.getItem(RECENT_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.slice(0, limit || 8) : [];
    } catch (e) { return []; }
  }

  function rememberRecent(storage, entry, limit) {
    const lim = limit || 8;
    const list = recentList(storage, 64).filter(function (e) { return e.path !== entry.path; });
    list.unshift(Object.assign({ savedAt: new Date().toISOString() }, entry));
    const trimmed = list.slice(0, lim);
    try { storage.setItem(RECENT_KEY, JSON.stringify(trimmed)); } catch (e) {}
    return trimmed;
  }

  function forgetRecent(storage, path) {
    const list = recentList(storage, 64).filter(function (e) { return e.path !== path; });
    try { storage.setItem(RECENT_KEY, JSON.stringify(list)); } catch (e) {}
    return list;
  }

  /* ---------- 自动备份 ---------- */
  function writeBackup(storage, doc) {
    try {
      storage.setItem(BACKUP_KEY, JSON.stringify({ savedAt: new Date().toISOString(), doc: doc }));
      return true;
    } catch (e) { return false; }
  }

  function readBackup(storage) {
    try {
      const raw = storage.getItem(BACKUP_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.doc) return null;
      return parsed;
    } catch (e) { return null; }
  }

  function clearBackup(storage) {
    try { storage.removeItem(BACKUP_KEY); return true; } catch (e) { return false; }
  }

  /* ---------- 只读模式 ---------- */
  function isReadOnly(doc, flag) {
    if (flag) return true;
    return !!(doc && doc.readOnly);
  }

  /* 只读时禁止写入的守卫 */
  function guardWrite(readOnly, action) {
    if (readOnly) throw new Error('项目为只读模式，' + (action || '该操作') + '已被阻止');
    return true;
  }

  /* ---------- 示例项目 ---------- */
  function sampleProjects() {
    return [
      {
        id: 'block-hole',
        name: '带孔方块',
        description: '60×60×40 方块 + ø16 通孔 + 倒角，适合练三视图',
        build: function () {
          return {
            base: { baseType: 'box', params: { len: 60, wid: 60, h: 40 } },
            features: [
              { type: 'hole', params: { dia: 16, depth: 200 }, op: 'subtract' },
              { type: 'chamfer', params: { size: 4, length: 40 }, op: 'subtract' }
            ]
          };
        }
      },
      {
        id: 'shaft-keyway',
        name: '带键槽轴',
        description: 'ø40×90 轴 + 键槽，适合练剖视与中心线',
        build: function () {
          return {
            base: { baseType: 'cylinder', params: { dia: 40, h: 90 } },
            features: [
              { type: 'keyway', params: { len: 40, width: 10, depth: 5, shaftR: 20 }, op: 'subtract' }
            ]
          };
        }
      },
      {
        id: 'flange-rib',
        name: '加强筋圆盘',
        description: 'ø80×24 圆盘 + 四个加强筋，适合练剖切与尺寸',
        build: function () {
          return {
            base: { baseType: 'cylinder', params: { dia: 80, h: 24 } },
            features: [
              { type: 'rib', params: { len: 26, h: 20, thickness: 8 }, op: 'union' },
              { type: 'hole', params: { dia: 20, depth: 200 }, op: 'subtract' }
            ]
          };
        }
      }
    ];
  }

  const api = {
    FORMAT, VERSION, migrate, build, validate,
    recentList, rememberRecent, forgetRecent,
    writeBackup, readBackup, clearBackup,
    isReadOnly, guardWrite, sampleProjects
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ProjectFile = api;
})(typeof window === 'object' ? window : globalThis);
