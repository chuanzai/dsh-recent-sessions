// @local/dsh-recent-sessions — 侧边栏「最近的会话」区段（client 半）
//
// 在侧边栏「工作区」区段上方插入一个可折叠的「最近的会话」列表：
//   · 跨全部工作区，按 updatedAt 倒序取前 10 条；
//   · 排除空白 New Session、subagent 会话与归档会话；
//   · 点击行 = 打开该会话（ctx.uiWorkspace.openSession）；
//   · 折叠状态存 localStorage，默认展开。
//
// 自动化任务（定时任务）支持（2026-12-17，修「主列表有钟标、本区段没有」）：
//   · 行首 16px 槽位：运行中显示旋转弧（照旧），空闲且有「活动」定时任务
//     的会话画宿主同款 14px 时钟标（优先宿主 SVG sprite
//     `#dsw-icon-clock-outline-regular`，缺失时内联同款 path 兜底），
//     与宿主 `dsh-client-ui-schedule` 的 Session 行钟标同几何同语义
//     （仅 `status === 'active'` 的任务计标，paused/ended 不算）；
//   · 宿主列表的 updatedAt 只随「人工 prompt」推进（source.kind='user'），
//     定时投递（source.kind='schedule'）不更新它 → 纯定时驱动的会话
//     （如股票策略会话：每天 09:00/14:30/16:05 投递、数日无人工输入）
//     在本区段显示陈旧时间并跌出前 10。故本区段的排序与相对时间改用
//     max(列表 updatedAt, 该会话最新一次已确认投递时间)——数据同源
//     （schedule/catalog() 的 lastDelivery.deliveredAt）。
//   · 数据 = 一次共享的 `schedule/catalog()` 读取 + `schedule/changed` /
//     `connection/reset` 失效重读（宿主每次投递后会发 changed → 行随
//     投递实时刷新），N 行共一次查询，失败/未结算时不画标不改时间。
//
// 为什么是 DOM 插入而不是槽位：sidebar 壳在「工作区」区段上方没有预留槽位，
// sidebar.workspaces 是 single 槽位，替换它会丢掉整个 WorkspaceBrowser
// （组件未从 @deepseek-ai/dsh-client-ui-workspace/client 导出）。
// 因此把容器插进 regionArea（工作区槽位宿主）的第一个子节点位置，用独立
// React root 渲染；数据直接订阅 sessions / workspaces / locale 服务的快照源
// （useSyncExternalStore），不读任何宿主组件内部。
// 锚点 [data-sidebar-scrollport] 是宿主 README 声明的「稳定标记」。

window.__ModuleLoader__.load({
  id: '@local/dsh-recent-sessions',
  factory(require) {
    const React = require('react');
    const { useState, useMemo, useEffect, useSyncExternalStore } = React;
    let createRoot = null;
    try {
      createRoot = require('react-dom/client').createRoot;
    } catch (err) {
      console.warn('[dsh-recent-sessions] react-dom/client unavailable', err);
    }
    const h = React.createElement;

    const NS = 'dsh-recent-sessions';
    const LIMIT = 10;
    const LS_KEY = 'dsh-recent-sessions:collapsed';

    /* ------------------------------ dictionaries ------------------------------ */

    const zh = {
      title: '最近的会话',
      collapse: '折叠',
      expand: '展开',
      'time.now': '刚刚',
      'time.minutes': '{n}分钟',
      'time.hours': '{n}小时',
      'time.days': '{n}天',
      'time.months': '{n}个月',
      'time.years': '{n}年',
      'schedule.mark': '{n} 个自动化任务',
      'schedule.next': '⏱ {title}（下次 {time}）',
    };
    const en = {
      title: 'Recent sessions',
      collapse: 'Collapse',
      expand: 'Expand',
      'time.now': 'now',
      'time.minutes': '{n}min',
      'time.hours': '{n}h',
      'time.days': '{n}d',
      'time.months': '{n}mo',
      'time.years': '{n}y',
      'schedule.mark': '{n} automation task(s)',
      'schedule.next': '⏱ {title} (next {time})',
    };

    /* --------------------------------- styles --------------------------------- */
    // 全部取自宿主 token（--dsw-alias-* / --dsh-sidebar-*），行几何逐字对齐
    // dsh-client-ui-workspace 的 sessionRow（32px 高、12px 圆角、paint-inset）。

    const CSS = `
.drs-section-host { display: flex; flex-direction: column; }
.drs-section { display: flex; flex-direction: column; padding: 4px 0 2px; }
.drs-header {
  display: flex; align-items: center; gap: var(--dsh-sidebar-label-gap, 6px);
  height: 32px; width: 100%; box-sizing: border-box; margin: 0;
  border: 0; background: transparent;
  border-inline: var(--dsh-sidebar-paint-inset, 3px) solid transparent;
  background-clip: padding-box;
  border-radius: var(--dsw-radius-md, 12px);
  padding: 0 8px;
  padding-inline-start: calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px));
  color: var(--dsw-alias-label-tertiary);
  font: inherit; text-align: start; cursor: pointer;
  -webkit-user-select: none; user-select: none;
}
@media (hover: hover) {
  .drs-header:hover { background-color: var(--dsw-alias-interactive-bg-hover); }
  .drs-row:hover { background-color: var(--dsw-alias-interactive-bg-hover); }
}
.drs-label { font-size: 14px; line-height: 20px; }
.drs-chevron { flex: none; display: inline-flex; transition: transform 150ms var(--ds-ease-in-out, ease); }
.drs-chevron.open { transform: rotate(90deg); }
.drs-list { display: flex; flex-direction: column; }
.drs-row {
  display: flex; align-items: center; gap: var(--dsh-sidebar-label-gap, 6px);
  height: 32px; width: 100%; box-sizing: border-box; margin: 0;
  border: 0; background: transparent;
  border-inline: var(--dsh-sidebar-paint-inset, 3px) solid transparent;
  background-clip: padding-box;
  border-radius: var(--dsw-radius-md, 12px);
  padding: 0 8px;
  padding-inline-start: calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px));
  color: var(--dsw-alias-label-primary);
  font: inherit; text-align: start; cursor: pointer;
  -webkit-user-select: none; user-select: none;
}
.drs-row.selected { background-color: var(--dsw-alias-interactive-bg-hover); }
.drs-slot {
  flex: none; width: 16px; height: 20px; display: inline-flex;
  align-items: center; justify-content: center;
  color: var(--dsw-alias-label-tertiary);
}
.drs-title {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 14px; line-height: 20px;
}
.drs-time {
  flex: none; font-size: 10px; line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.drs-spinner { animation: drs-spin 0.9s linear infinite; }
@keyframes drs-spin { to { transform: rotate(360deg); } }
/* 空闲行的自动化任务钟标：逐字对齐宿主 dsh-client-ui-schedule 的 .mark
 * （16×20 槽位、tertiary 色），保证与主列表行首标同几何。 */
.drs-schedule-mark {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 16px; height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
.drs-visually-hidden {
  position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip: rect(0 0 0 0); white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .drs-spinner { animation-duration: 2.4s; }
  .drs-chevron { transition: none; }
}
`;

    /* -------------------------------- utilities ------------------------------- */

    function readCollapsed() {
      try { return localStorage.getItem(LS_KEY) === '1'; } catch { return false; }
    }
    function writeCollapsed(value) {
      try { localStorage.setItem(LS_KEY, value ? '1' : '0'); } catch { /* 隐私模式等 */ }
    }

    /** 与宿主 Rows.tsx 相同的紧凑相对时间分桶（刚刚 / N分钟 / N小时 / …）。 */
    function relParts(updatedAt, now) {
      const diff = Math.max(0, now - updatedAt);
      const minutes = Math.floor(diff / 60000);
      if (minutes < 1) return { unit: 'now' };
      if (minutes < 60) return { unit: 'minutes', n: minutes };
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return { unit: 'hours', n: hours };
      const days = Math.floor(hours / 24);
      if (days < 30) return { unit: 'days', n: days };
      const months = Math.floor(days / 30);
      if (months < 12) return { unit: 'months', n: months };
      return { unit: 'years', n: Math.floor(months / 12) };
    }
    function timeLabel(updatedAt, now, t) {
      const { unit, n } = relParts(updatedAt, now);
      return unit === 'now' ? t('time.now') : t('time.' + unit, { n });
    }
    function absTime(ts) {
      const d = new Date(ts);
      const p = (v) => String(v).padStart(2, '0');
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
        + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    /* ------------------------- schedule catalog ------------------------- */

    /**
     * 宿主定时任务目录，本区段所有行共享：一次 `schedule/catalog()` 读取 +
     * `schedule/changed` / `connection/reset` 失效重读——与宿主
     * `dsh-client-ui-schedule` 的 Session 行钟标同源（宿主每次投递后发
     * `schedule/changed`，行随投递实时刷新）。未结算 / 失败 / 无权限时
     * `settled` 保持 false：不画标、不改时间（宿主同样语义）。
     * `getSnapshot` 返回稳定引用（仅 publish 时换新对象），供
     * useSyncExternalStore 安全订阅。
     */
    function createScheduleCatalog(ctx) {
      let snapshot = { records: [], settled: false };
      const listeners = new Set();
      let epoch = 0;
      let disposed = false;
      let changeDisposer = null;
      let resetDisposer = null;

      const publish = (next) => {
        snapshot = next;
        for (const listener of [...listeners]) {
          try { listener(); } catch { /* 订阅方可能已卸载 */ }
        }
      };

      const load = () => {
        if (disposed) return;
        const face = ctx.remote && ctx.remote.schedule;
        if (face === undefined || face.catalog === undefined) return;
        const current = ++epoch;
        Promise.resolve()
          .then(() => face.catalog())
          .then((result) => {
            if (disposed || current !== epoch) return;
            // 失败保持上一份快照（宿主同样：失败不覆盖 settled 状态）。
            if (result !== null && result !== undefined && result.ok === true) {
              publish({ records: result.value || [], settled: true });
            }
          })
          .catch(() => { /* 传输层拒绝：同上，保持上一份快照 */ });
      };

      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          if (listeners.size === 1 && !disposed) {
            try {
              changeDisposer = ctx.remote.$on('schedule/changed', load);
              resetDisposer = ctx.on('connection/reset', load);
            } catch { changeDisposer = null; resetDisposer = null; }
            load();
          }
          return () => {
            listeners.delete(listener);
            if (listeners.size === 0 && !disposed) {
              if (changeDisposer !== null) { try { changeDisposer(); } catch { /* 幂等 */ } changeDisposer = null; }
              if (resetDisposer !== null) { try { resetDisposer(); } catch { /* 幂等 */ } resetDisposer = null; }
              epoch++;
            }
          };
        },
        dispose() {
          disposed = true;
          listeners.clear();
          if (changeDisposer !== null) { try { changeDisposer(); } catch { /* 幂等 */ } changeDisposer = null; }
          if (resetDisposer !== null) { try { resetDisposer(); } catch { /* 幂等 */ } resetDisposer = null; }
          epoch++;
        },
      };
    }

    /** 无目录可用的静态空存储（引用稳定，getSnapshot 不得返回新对象）。 */
    const EMPTY_CATALOG_SNAPSHOT = Object.freeze({ records: [], settled: false });
    const NO_CATALOG = {
      subscribe: () => () => {},
      getSnapshot: () => EMPTY_CATALOG_SNAPSHOT,
      dispose() {},
    };

    /** 目录条目投递到的会话；`new` 目标解析为最近一次投递的目标。 */
    function taskTargetSession(task) {
      const target = task.target;
      if (target === undefined || target === null) return undefined;
      return target.kind === 'new'
        ? (task.lastDelivery !== undefined ? task.lastDelivery.targetSessionId : undefined)
        : target.sessionId;
    }

    /** 会话行是否应展示该任务——与宿主 SessionScheduleMark 同一判定。 */
    function taskInvolvesSession(task, sessionId) {
      if (Array.isArray(task.involvedSessionIds) && task.involvedSessionIds.indexOf(sessionId) !== -1) return true;
      return taskTargetSession(task) === sessionId;
    }

    const EMPTY_SCHEDULE_FACTS = Object.freeze({ hasActive: false, records: [], lastDeliveryAt: 0 });

    /**
     * 把一个会话的活动定时任务从已结算目录里投影出来（宿主
     * `selectSessionScheduleFacts` 的本地等价物）：
     * 仅 `status === 'active'` 的任务计标（paused/ended 不算）；
     * `lastDeliveryAt` = 该会话最新一次已确认投递时间（UTC 字符串转 ms）——
     * 宿主列表的 updatedAt 只随人工 prompt 推进，定时投递不更新它，
     * 本区段靠这个值把纯定时驱动的会话留在「最近」。
     */
    function selectScheduleFacts(snapshot, sessionId) {
      if (!snapshot.settled) return EMPTY_SCHEDULE_FACTS;
      const records = [];
      let lastDeliveryAt = 0;
      for (const record of snapshot.records) {
        if (record.status !== 'active' || !taskInvolvesSession(record, sessionId)) continue;
        records.push(record);
        const at = record.lastDelivery !== undefined ? Date.parse(record.lastDelivery.deliveredAt) : NaN;
        if (!Number.isNaN(at) && at > lastDeliveryAt) lastDeliveryAt = at;
      }
      if (records.length === 0) return EMPTY_SCHEDULE_FACTS;
      return { hasActive: true, records, lastDeliveryAt };
    }

    /* -------------------------------- components ------------------------------ */

    function Chevron({ open }) {
      return h('span', { className: 'drs-chevron' + (open ? ' open' : ''), 'aria-hidden': 'true' },
        h('svg', { width: 16, height: 16, viewBox: '0 0 16 16' },
          h('path', { d: 'M6 4.5 10.5 8 6 11.5Z', fill: 'currentColor' })));
    }

    /** 运行中指示：复刻宿主 StateDot 的 14px 旋转弧线（track + arc）。 */
    function Spinner() {
      return h('svg', { className: 'drs-spinner', width: 14, height: 14, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
        h('circle', { cx: 12, cy: 12, r: 9.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, opacity: 0.25 }),
        h('circle', { cx: 12, cy: 12, r: 9.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-dasharray': '15 45', 'stroke-linecap': 'round' }));
    }

    /** 14px 时钟：优先宿主图标 sprite（与主列表钟标逐字同源），缺失时内联同款 path 兜底。 */
    function ClockGlyph() {
      if (typeof document !== 'undefined'
        && document.querySelector('symbol[id="dsw-icon-clock-outline-regular"]') !== null) {
        return h('svg', { width: 14, height: 14, 'aria-hidden': 'true' },
          h('use', { href: '#dsw-icon-clock-outline-regular' }));
      }
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
        h('path', { d: 'M8 14C11.3137 14 14 11.3137 14 8C14 4.68629 11.3137 2 8 2C4.68629 2 2 4.68629 2 8C2 11.3137 4.68629 14 8 14Z', fill: 'none', stroke: 'currentColor' }),
        h('path', { d: 'M8 4.31V8.46L11 10.08', fill: 'none', stroke: 'currentColor' }));
    }

    /** 空闲行的行首自动化任务钟标（宿主同款几何：16×20 槽位 + 14px 图标）。 */
    function ScheduleMark({ facts, t }) {
      return h('span', { className: 'drs-schedule-mark', 'data-drs-schedule-mark': '' },
        h(ClockGlyph),
        h('span', { className: 'drs-visually-hidden' }, t('schedule.mark', { n: facts.records.length })));
    }

    function SessionRow({ ctx, session, facts, t, now }) {
      const selected = (session.retainedBy && session.retainedBy.mainView > 0) || false;
      // 有效「最近」= max(列表 updatedAt, 该会话最新一次定时投递)：
      // 宿主列表的 updatedAt 不含 schedule 投递，不补偿则纯定时会话会沉底。
      const effectiveUpdatedAt = Math.max(session.updatedAt || 0, facts.lastDeliveryAt);
      const taskLines = facts.hasActive
        ? facts.records.map((record) => t('schedule.next', {
          title: record.title || '',
          time: record.scheduledAt ? absTime(Date.parse(record.scheduledAt)) : '—',
        }))
        : [];
      const tip = session.displayTitle
        + (session.cwd ? '\n' + session.cwd : '')
        + '\n' + absTime(effectiveUpdatedAt)
        + (taskLines.length > 0 ? '\n' + taskLines.join('\n') : '');
      return h('button', {
        type: 'button',
        className: 'drs-row' + (selected ? ' selected' : ''),
        title: tip,
        'aria-current': selected ? 'true' : undefined,
        onClick: () => { ctx.uiWorkspace.openSession(session.id); },
      },
        // 行首槽位：运行中 = 旋转弧（照旧，宿主语义——状态点优先于环境标记）；
        // 空闲且有活动定时任务 = 钟标；否则留空。
        h('span', { className: 'drs-slot' }, session.running ? h(Spinner)
          : (facts.hasActive ? h(ScheduleMark, { facts, t }) : null)),
        h('span', { className: 'drs-title' }, session.displayTitle),
        h('span', { className: 'drs-time' }, timeLabel(effectiveUpdatedAt, now, t)),
      );
    }

    function RecentSection({ ctx, catalog }) {
      const list = useSyncExternalStore(
        (cb) => ctx.sessions.list.subscribe(cb),
        () => ctx.sessions.list.getSnapshot(),
      );
      const ws = useSyncExternalStore(
        (cb) => ctx.workspaces.list.subscribe(cb),
        () => ctx.workspaces.list.getSnapshot(),
      );
      const loc = useSyncExternalStore(
        (cb) => ctx.locale.subscribe(cb),
        () => ctx.locale.getSnapshot(),
      );
      // 共享宿主定时任务目录：N 行一次查询，changed/reset 后自动重读。
      // 直接传 catalog 的方法引用（createScheduleCatalog 里一次创建、身份稳定）——
      // 若传新创建的箭头函数，React 会在每次重渲染时重订阅，0→1 监听迁移
      // 会反复触发 load()（catalog 查询乒乓，甚至自激循环）。
      const scheduleSnapshot = useSyncExternalStore(
        catalog.subscribe,
        catalog.getSnapshot,
      );
      const t = useMemo(() => ctx.locale.bind(NS), [loc.revision]);

      const [collapsed, setCollapsed] = useState(readCollapsed);
      const [now, setNow] = useState(() => Date.now());
      useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(id);
      }, []);

      const recent = useMemo(() => {
        const archived = new Set(ws.archivedSessionIds || []);
        const rows = [];
        const factsBySession = new Map();
        for (const id of list.ids) {
          const s = list.byId[id];
          if (!s || s.blank || s.origin === 'subagent' || archived.has(id)) continue;
          factsBySession.set(id, selectScheduleFacts(scheduleSnapshot, id));
          rows.push(s);
        }
        // 排序按有效「最近」：max(列表 updatedAt, 最新定时投递)——纯定时驱动
        // 的会话（人工 prompt 数日未更新）靠投递时间留在前 10。
        const eff = (s) => Math.max(s.updatedAt || 0, (factsBySession.get(s.id) || EMPTY_SCHEDULE_FACTS).lastDeliveryAt);
        rows.sort((a, b) => eff(b) - eff(a));
        return { rows: rows.slice(0, LIMIT), factsBySession };
      }, [list, ws, scheduleSnapshot]);

      if (recent.rows.length === 0) return null;

      const toggle = () => setCollapsed((c) => { const next = !c; writeCollapsed(next); return next; });

      return h('section', { className: 'drs-section', 'aria-label': t('title') },
        h('button', {
          type: 'button',
          className: 'drs-header',
          onClick: toggle,
          'aria-expanded': !collapsed,
          title: collapsed ? t('expand') : t('collapse'),
        },
          h(Chevron, { open: !collapsed }),
          h('span', { className: 'drs-label' }, t('title')),
        ),
        !collapsed && h('div', { className: 'drs-list' },
          recent.rows.map((s) => h(SessionRow, {
            key: s.id, ctx, session: s,
            facts: recent.factsBySession.get(s.id) || EMPTY_SCHEDULE_FACTS,
            t, now,
          }))),
      );
    }

    /* ------------------------------ DOM placement ----------------------------- */

    function mountSection(ctx, catalog) {
      const cleanup = [];

      const style = document.createElement('style');
      style.setAttribute('data-dsh-recent-sessions', '');
      style.textContent = CSS;
      document.head.appendChild(style);
      cleanup.push(() => style.remove());

      if (createRoot === null) return () => { for (const f of cleanup) f(); };

      const container = document.createElement('div');
      container.className = 'drs-section-host';
      let root = null;

      const ensureRoot = () => {
        if (root === null) {
          root = createRoot(container);
          root.render(h(RecentSection, { ctx, catalog }));
        }
      };

      // 落点 = nav.panelList（面板导航）的最后一个子节点：紧贴「工作区」区段
      // 上方，且随导航一起先滚走（scrollArea 是 8px/auto/2px/一屏 的网格，
      // 工作区行固定一屏，插进 regionArea 会溢出压到底部）。
      // 没有面板导航时退到 regionArea（工作区槽位宿主）的第一个子节点。
      const findTarget = (sp) => {
        const nav = sp.querySelector(':scope > nav');
        if (nav !== null) return { parent: nav, before: null };
        for (const child of sp.children) {
          if (child !== container && child.querySelector(':scope > [data-slot]')) {
            return { parent: child, before: child.firstChild };
          }
        }
        return null;
      };

      const place = () => {
        const sp = document.querySelector('[data-sidebar-scrollport]');
        if (sp === null) {
          // 侧栏折叠成 56px 轨道 / 抽屉关闭：展开内容整体卸载，跟着撤走。
          if (container.isConnected) container.remove();
          return;
        }
        const target = findTarget(sp);
        if (target === null) return;
        if (container.parentElement === target.parent
          && (target.before === null ? container.nextSibling === null : container.nextSibling === target.before)) return;
        target.parent.insertBefore(container, target.before);
        ensureRoot();
      };

      // 侧栏展开/折叠、抽屉开合都会增删 scrollport；rAF 节流重定位。
      let queued = false;
      const schedule = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; place(); });
      };
      const observer = new MutationObserver(schedule);
      observer.observe(document.body, { childList: true, subtree: true });
      cleanup.push(() => observer.disconnect());

      place();

      return () => {
        for (const f of cleanup) { try { f(); } catch { /* 幂等清理 */ } }
        if (root !== null) { const r = root; root = null; r.unmount(); }
        container.remove();
      };
    }

    /* --------------------------------- module --------------------------------- */

    return {
      name: '@local/dsh-recent-sessions',
      // 'remote' / 'remote.schedule'：宿主定时任务目录（schedule/catalog、
      // schedule/changed）；本 web 应用恒载 dsh-client-ui-schedule，
      // 'remote.schedule' 服务名与其 inject 清单同源。
      inject: ['locale', 'remote', 'remote.schedule', 'sessions', 'uiWorkspace', 'workspaces'],
      apply(ctx) {
        try {
          ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-recent-sessions: dictionaries');
          let catalog = null;
          try {
            catalog = createScheduleCatalog(ctx);
          } catch (err) {
            console.warn('[dsh-recent-sessions] schedule catalog unavailable', err);
          }
          const unmount = mountSection(ctx, catalog || NO_CATALOG);
          return () => {
            unmount();
            if (catalog !== null) catalog.dispose();
          };
        } catch (err) {
          console.error('[dsh-recent-sessions] mounting failed', err);
        }
      },
    };
  },
});
