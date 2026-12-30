// @local/dsh-recent-sessions — 侧边栏「最近的会话」区段（client 半）
//
// 在侧边栏「工作区」区段上方插入一个可折叠的「最近的会话」列表：
//   · 跨全部工作区，按 updatedAt 倒序取前 10 条；
//   · 排除空白 New Session、subagent 会话与归档会话；
//   · 点击行 = 打开该会话（ctx.uiWorkspace.openSession）；
//   · 折叠状态存 localStorage，默认展开。
//
// 会话状态与自动化任务支持（2026-12-30，对齐宿主工作区 Session 行）：
//   · 行首 16px 槽位优先展示宿主统一状态：等待审批 / 计划待审 / 等待回答、
//     运行中、子智能体运行中、未读完成 / 运行失败；状态优先级与宿主
//     `sessionStatuses` 一致（pending > running > subagents > completion > idle）。
//   · 只有主状态为 idle 时才让位给「活动」定时任务的宿主同款 14px 时钟标
//     （优先宿主 SVG sprite `#dsw-icon-clock-outline-regular`，缺失时内联同款
//     path 兜底）；paused/ended 不计标，且钟标只统计主列表相同的固定
//     target.sessionId。状态点与时钟共用同一 16×20 槽位，避免同时出现两个行首标识；
//   · 待审批 / 计划待审 / 待回答还复用宿主的紧凑 trailingLabel，替换相对时间；
//   · recent 列表的排序与 tooltip 仍保留既有的广义活动任务投影（involvedSessionIds
//     及 new 目标的最近投递），与行首钟标的固定目标判定分离；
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
// React root 渲染；数据直接订阅 sessions / workspaces / locale /
// uiSession.sessionStatus 服务的快照源（useSyncExternalStore），不读任何宿主组件内部。
// 锚点 [data-sidebar-scrollport] 是宿主 README 声明的「稳定标记」。

window.__ModuleLoader__.load({
  id: '@local/dsh-recent-sessions',
  factory(require) {
    const React = require('react');
    const { useState, useMemo, useEffect, useLayoutEffect, useRef, useSyncExternalStore } = React;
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
      'status.running': '进行中',
      'status.subagentsRunning.one': '{n} 个子智能体运行中',
      'status.subagentsRunning.other': '{n} 个子智能体运行中',
      'status.idle': '空闲',
      'status.waitingApproval': '等待审批',
      'status.planReview': '计划待审',
      'status.waitingAnswer': '等待回答',
      'status.compact.approval': '待审批',
      'status.compact.planReview': '计划待审',
      'status.compact.answer': '待回答',
      'status.unread': '未读',
      'status.failed': '运行出错',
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
      'status.running': 'Running',
      'status.subagentsRunning.one': '{n} subagent running',
      'status.subagentsRunning.other': '{n} subagents running',
      'status.idle': 'Idle',
      'status.waitingApproval': 'Waiting for approval',
      'status.planReview': 'Plan awaiting review',
      'status.waitingAnswer': 'Waiting for answer',
      'status.compact.approval': 'Approval',
      'status.compact.planReview': 'Plan review',
      'status.compact.answer': 'Answer',
      'status.unread': 'Unread',
      'status.failed': 'Run failed',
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
/* 与宿主 StateDot 同语义：solid states 是 10px 盒中的 6px 圆点，
 * ongoing 是 14px 双层旋转弧。全部颜色仍取宿主 theme token。 */
.drs-dot {
  position: relative; display: inline-block; flex: none;
}
.drs-dot::after {
  content: ''; position: absolute; inset: 20%; border-radius: 50%;
  corner-shape: round; background: currentColor;
}
.drs-dot[data-state='done'] { color: var(--dsw-alias-state-success-primary); }
.drs-dot[data-state='warning'] { color: var(--dsw-alias-state-warn-primary); }
.drs-dot[data-state='error'] { color: var(--dsw-alias-state-error-primary); }
.drs-dot[data-state='idle'] { color: var(--dsw-alias-state-idle-primary); }
.drs-spinner {
  position: relative; display: inline-block; flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.drs-spinner-track,
.drs-spinner-arc {
  position: absolute; box-sizing: border-box;
  border: var(--drs-state-dot-stroke) solid currentColor;
  border-radius: 50%; corner-shape: round;
}
.drs-spinner-track { inset: var(--drs-state-dot-inset); opacity: 0.25; }
.drs-spinner-rotor {
  position: absolute; inset: 0;
  animation: drs-state-dot-rotate 1.5s linear infinite;
  animation-delay: var(--drs-state-dot-phase, 0ms);
  will-change: transform;
}
.drs-spinner-clip {
  position: absolute; top: 0; width: 50%; height: 100%; overflow: hidden;
}
.drs-spinner-clip[data-side='left'] { left: 0; }
.drs-spinner-clip[data-side='right'] { right: 0; }
.drs-spinner-arc {
  top: var(--drs-state-dot-inset);
  width: calc(200% - 2 * var(--drs-state-dot-inset));
  height: calc(100% - 2 * var(--drs-state-dot-inset));
  forced-color-adjust: none; will-change: transform;
}
.drs-spinner-clip[data-side='left'] .drs-spinner-arc {
  left: var(--drs-state-dot-inset);
  border-color: currentColor transparent transparent currentColor;
  transform: rotate(81deg);
  animation: drs-state-dot-breathe-left 1.5s ease-in-out infinite;
  animation-delay: var(--drs-state-dot-phase, 0ms);
}
.drs-spinner-clip[data-side='right'] .drs-spinner-arc {
  right: var(--drs-state-dot-inset);
  border-color: currentColor currentColor transparent transparent;
  transform: rotate(-81deg);
  animation: drs-state-dot-breathe-right 1.5s ease-in-out infinite;
  animation-delay: var(--drs-state-dot-phase, 0ms);
}
.drs-spinner[data-drs-state-dot-restart] .drs-spinner-rotor,
.drs-spinner[data-drs-state-dot-restart] .drs-spinner-arc {
  animation-name: none;
}
@keyframes drs-state-dot-rotate { to { transform: rotate(360deg); } }
@keyframes drs-state-dot-breathe-left {
  0%, 100% { transform: rotate(99deg); }
  50% { transform: rotate(62.5deg); }
}
@keyframes drs-state-dot-breathe-right {
  0%, 100% { transform: rotate(-99deg); }
  50% { transform: rotate(-62.5deg); }
}
@media (forced-colors: active) {
  .drs-spinner-clip[data-side='left'] .drs-spinner-arc {
    border-color: CanvasText transparent transparent CanvasText;
  }
  .drs-spinner-clip[data-side='right'] .drs-spinner-arc {
    border-color: CanvasText CanvasText transparent transparent;
  }
}
/* 空闲行的自动化任务钟标：与状态点共用宿主 16×20 行首槽位。 */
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
  .drs-spinner-rotor,
  .drs-spinner-clip[data-side='left'] .drs-spinner-arc,
  .drs-spinner-clip[data-side='right'] .drs-spinner-arc {
    animation: none; will-change: auto;
  }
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

    /** recent 列表的广义活动任务：保留 involvedSessionIds 与 new 目标的最近投递。 */
    function taskInvolvesSession(task, sessionId) {
      if (Array.isArray(task.involvedSessionIds) && task.involvedSessionIds.indexOf(sessionId) !== -1) return true;
      return taskTargetSession(task) === sessionId;
    }

    const EMPTY_SCHEDULE_FACTS = Object.freeze({ hasActive: false, records: [], lastDeliveryAt: 0 });

    /**
     * recent 列表的广义活动任务投影，用于排序和 tooltip：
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

    const EMPTY_SCHEDULE_MARK_FACTS = Object.freeze({ hasActive: false, records: [] });

    /** 行首钟标与宿主 selectSessionScheduleFacts 对齐：仅固定 target.sessionId。 */
    function selectScheduleMarkFacts(snapshot, sessionId) {
      if (!snapshot.settled) return EMPTY_SCHEDULE_MARK_FACTS;
      const records = snapshot.records.filter((record) => record.status === 'active'
        && record.target !== undefined && record.target !== null
        && record.target.kind !== 'new' && record.target.sessionId === sessionId);
      return records.length === 0 ? EMPTY_SCHEDULE_MARK_FACTS : { hasActive: true, records };
    }

    /* --------------------------- unified session status ------------------------ */

    const EMPTY_STATUS_SNAPSHOT = new Map();
    const NO_STATUS = {
      subscribe: () => () => {},
      getSnapshot: () => EMPTY_STATUS_SNAPSHOT,
    };
    const EMPTY_SESSION_STATUS_FACTS = Object.freeze({
      running: false,
      runningSubagentCount: 0,
      completed: false,
      failed: false,
      pendingInteraction: undefined,
    });

    /** 与宿主 tree.ts 的 visiblePendingKind 一致，只暴露工作区行支持的交互。 */
    function visiblePendingKind(kind) {
      return kind === 'approval' || kind === 'plan-review' || kind === 'question' ? kind : undefined;
    }

    /** 与宿主 runningChildCount 同源：子智能体目录 + unified status 的 running 状态。 */
    function runningChildCount(list, parentId, statusSnapshot) {
      const catalog = list.projectionsBySession[parentId]?.values.subagentCatalog;
      if (!Array.isArray(catalog)) return 0;
      return catalog.reduce((count, child) => count + (
        (statusSnapshot.get(child.id)?.running ?? list.byId[child.id]?.running) === true ? 1 : 0
      ), 0);
    }

    /** 从宿主统一 status 表和 Session list 投影一行，不另读 session 日志。 */
    function selectSessionStatusFacts(list, statusSnapshot, sessionId) {
      const session = list.byId[sessionId];
      if (!session) return EMPTY_SESSION_STATUS_FACTS;
      const status = statusSnapshot.get(sessionId);
      return {
        running: status?.running ?? session.running,
        runningSubagentCount: runningChildCount(list, sessionId, statusSnapshot),
        completed: status?.completionUnread === true,
        failed: status?.completionFailed === true,
        pendingInteraction: visiblePendingKind(status?.pendingInteraction?.kind),
      };
    }

    /** 与宿主 Rows.tsx 的 sessionStatuses 同优先级、同文案；只返回当前行需要的状态。 */
    function sessionStatuses(node, t) {
      const subagents = node.runningSubagentCount === 0
        ? undefined
        : {
          state: 'ongoing',
          label: t(node.runningSubagentCount === 1 ? 'status.subagentsRunning.one' : 'status.subagentsRunning.other', { n: node.runningSubagentCount }),
        };
      let pending;
      switch (node.pendingInteraction) {
        case 'approval':
          pending = {
            state: 'warning', label: t('status.waitingApproval'), trailingLabel: t('status.compact.approval'),
          };
          break;
        case 'plan-review':
          pending = {
            state: 'warning', label: t('status.planReview'), trailingLabel: t('status.compact.planReview'),
          };
          break;
        case 'question':
          pending = {
            state: 'warning', label: t('status.waitingAnswer'), trailingLabel: t('status.compact.answer'),
          };
          break;
        case undefined: break;
        default: return [{ state: 'idle', label: t('status.idle') }];
      }
      const completion = node.failed
        ? { state: 'error', label: t('status.failed') }
        : { state: 'done', label: t('status.unread') };
      const unread = node.completed ? [completion] : [];
      if (pending !== undefined) return subagents === undefined ? [pending, ...unread] : [pending, subagents, ...unread];
      if (node.running) {
        const primary = { state: 'ongoing', label: t('status.running') };
        return subagents === undefined ? [primary, ...unread] : [primary, subagents, ...unread];
      }
      if (subagents !== undefined) return [subagents, ...unread];
      if (node.completed) return [completion];
      return [{ state: 'idle', label: t('status.idle') }];
    }

    /* -------------------------------- components ------------------------------ */

    function Chevron({ open }) {
      return h('span', { className: 'drs-chevron' + (open ? ' open' : ''), 'aria-hidden': 'true' },
        h('svg', { width: 16, height: 16, viewBox: '0 0 16 16' },
          h('path', { d: 'M6 4.5 10.5 8 6 11.5Z', fill: 'currentColor' })));
    }

    /* 与宿主 OngoingLoaderClock 同算法的本地副本：negative delay 对齐
     * document timeline，animationcancel / 迟启动后通过 rAF 恢复相位。 */
    const DRS_LOADER_PERIOD_MS = 1500;
    const DRS_PHASE_PROPERTY = '--drs-state-dot-phase';
    const DRS_RESTART_ATTRIBUTE = 'data-drs-state-dot-restart';
    const DRS_CREATION_START_WINDOW_MS = 40;
    const DRS_CADENCE_SAMPLES = 6;
    const DRS_MAX_FIRST_FRAME_GAP_RATIO = 2;
    const DRS_FIRST_FRAME_GAP_EPSILON_MS = 1;
    const DRS_MAX_REPORT_FRAME_INDEX = 2;
    const DRS_SAME_FRAME_TOLERANCE_MS = 0.5;

    function drsReportedOnLateFrame(frames, reportFrame) {
      return frames.findIndex(frame => Math.abs(frame - reportFrame) <= DRS_SAME_FRAME_TOLERANCE_MS)
        > DRS_MAX_REPORT_FRAME_INDEX;
    }
    function drsStartedOnFirstFrame(frames) {
      const [r0, r1, r2, r3, r4, r5] = frames;
      const cadence = Math.min(r2 - r1, r3 - r2, r4 - r3, r5 - r4);
      return r1 - r0 <= DRS_MAX_FIRST_FRAME_GAP_RATIO * cadence + DRS_FIRST_FRAME_GAP_EPSILON_MS;
    }

    class DrsOngoingLoaderClock {
      constructor(element) {
        this.element = element;
        this.anchorFrame = 0;
        this.sampleFrame = 0;
        this.interrupted = false;
        this.phase = { kind: 'creating' };
      }
      start() {
        this.write(performance.now());
        this.element.addEventListener('animationstart', this.onStart);
        this.element.addEventListener('animationcancel', this.onCancel, true);
        this.restoreOnFrame();
      }
      stop() {
        if (this.anchorFrame !== 0) cancelAnimationFrame(this.anchorFrame);
        this.stopSampling();
        this.element.removeEventListener('animationstart', this.onStart);
        this.element.removeEventListener('animationcancel', this.onCancel, true);
      }
      write(timelineMs) {
        this.element.style.setProperty(DRS_PHASE_PROPERTY, `${-(timelineMs % DRS_LOADER_PERIOD_MS)}ms`);
      }
      stopSampling() {
        if (this.sampleFrame === 0) return;
        cancelAnimationFrame(this.sampleFrame);
        this.sampleFrame = 0;
      }
      restoreOnFrame(afterFrame) {
        const settle = (now) => {
          if (afterFrame !== undefined && now <= afterFrame) {
            this.anchorFrame = requestAnimationFrame(settle);
            return;
          }
          this.anchorFrame = 0;
          this.write(now);
          this.element.removeAttribute(DRS_RESTART_ATTRIBUTE);
          if (afterFrame === undefined) {
            this.phase = { kind: 'anchored', anchor: now, acceptedFrame: null };
          } else {
            this.phase = { kind: 'measuring', frames: [now], reportFrame: null };
            this.sampleFrame = requestAnimationFrame(this.sample);
          }
        };
        this.anchorFrame = requestAnimationFrame(settle);
      }
      restart(observedAt) {
        this.interrupted = false;
        this.stopSampling();
        this.phase = { kind: 'suspended' };
        this.element.setAttribute(DRS_RESTART_ATTRIBUTE, '');
        this.restoreOnFrame(observedAt);
      }
      sample = (now) => {
        this.sampleFrame = 0;
        if (this.phase.kind !== 'measuring') return;
        const frames = [...this.phase.frames, now];
        const { reportFrame } = this.phase;
        if (reportFrame !== null && drsReportedOnLateFrame(frames, reportFrame)) {
          this.restart(reportFrame);
          return;
        }
        if (frames.length < DRS_CADENCE_SAMPLES) {
          this.phase = { kind: 'measuring', frames, reportFrame };
          this.sampleFrame = requestAnimationFrame(this.sample);
          return;
        }
        if (reportFrame === null) {
          this.phase = { kind: 'expired' };
          return;
        }
        if (drsStartedOnFirstFrame(frames)) {
          this.phase = { kind: 'anchored', anchor: frames[0], acceptedFrame: reportFrame };
        } else {
          this.restart(reportFrame);
        }
      };
      onCancel = () => {
        if (this.element.hasAttribute(DRS_RESTART_ATTRIBUTE)) return;
        this.interrupted = true;
        if (this.phase.kind === 'measuring') this.phase = { ...this.phase, reportFrame: null };
      };
      onStart = () => {
        if (this.phase.kind === 'suspended') return;
        const observedAt = typeof document !== 'undefined' ? document.timeline?.currentTime : undefined;
        if (typeof observedAt !== 'number') {
          this.write(performance.now());
          return;
        }
        if (this.interrupted) {
          this.restart(observedAt);
          return;
        }
        switch (this.phase.kind) {
          case 'creating':
            this.write(performance.now());
            return;
          case 'expired':
            this.restart(observedAt);
            return;
          case 'anchored': {
            if (this.phase.acceptedFrame !== null) {
              if (observedAt !== this.phase.acceptedFrame) this.restart(observedAt);
              return;
            }
            const sinceAnchor = observedAt - this.phase.anchor;
            if (sinceAnchor < 0) this.write(performance.now());
            else if (sinceAnchor <= DRS_CREATION_START_WINDOW_MS) this.phase = { ...this.phase, acceptedFrame: observedAt };
            else this.restart(observedAt);
            return;
          }
          case 'measuring': {
            if (this.phase.reportFrame === null) {
              this.phase = { ...this.phase, reportFrame: observedAt };
              if (this.phase.frames.at(-1) === observedAt && drsReportedOnLateFrame(this.phase.frames, observedAt)) {
                this.restart(observedAt);
              }
            } else if (observedAt !== this.phase.reportFrame) {
              this.restart(observedAt);
            }
            return;
          }
        }
      };
    }

    /** 宿主 OngoingLoader 的 14px 双层旋转弧。 */
    function OngoingLoader() {
      const root = useRef(null);
      useLayoutEffect(() => {
        const element = root.current;
        if (element === null) return;
        const clock = new DrsOngoingLoaderClock(element);
        clock.start();
        return () => { clock.stop(); };
      }, []);
      const style = {
        width: 14,
        height: 14,
        '--drs-state-dot-stroke': '1.1666666667px',
        '--drs-state-dot-inset': '0.875px',
      };
      return h('span', {
        ref: root, className: 'drs-spinner', 'data-state': 'ongoing', style, 'aria-hidden': 'true',
      },
        h('span', { className: 'drs-spinner-track' }),
        h('span', { className: 'drs-spinner-rotor' },
          h('span', { className: 'drs-spinner-clip', 'data-side': 'left' },
            h('span', { className: 'drs-spinner-arc' })),
          h('span', { className: 'drs-spinner-clip', 'data-side': 'right' },
            h('span', { className: 'drs-spinner-arc' }))),
      );
    }

    /** 与宿主 StateDot 同几何：ongoing 14px，其他状态 10px。 */
    function StateDot({ state }) {
      if (state === 'ongoing') return h(OngoingLoader);
      return h('span', {
        className: 'drs-dot', 'data-state': state, style: { width: 10, height: 10 }, 'aria-hidden': 'true',
      });
    }

    /** 主状态点 + 所有状态的屏幕阅读器标签，与宿主 SessionStatusDots 一致。 */
    function SessionStatusDots({ statuses }) {
      return h(React.Fragment, null,
        h(StateDot, { state: statuses[0].state }),
        statuses.map((status) => h('span', {
          className: 'drs-visually-hidden', key: status.label,
        }, status.label)),
      );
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

    function SessionRow({ ctx, session, facts, markFacts, statusFacts, t, now }) {
      const selected = (session.retainedBy && session.retainedBy.mainView > 0) || false;
      const statuses = sessionStatuses(statusFacts, t);
      const primaryStatus = statuses[0];
      const showStatus = primaryStatus.state !== 'idle';
      // 有效「最近」= max(列表 updatedAt, 该会话最新一次定时投递)：
      // 宿主列表的 updatedAt 不含 schedule 投递，不补偿则纯定时会话会沉底。
      const effectiveUpdatedAt = Math.max(session.updatedAt || 0, facts.lastDeliveryAt);
      const taskLines = facts.hasActive
        ? facts.records.map((record) => t('schedule.next', {
          title: record.title || '',
          time: record.scheduledAt ? absTime(Date.parse(record.scheduledAt)) : '—',
        }))
        : [];
      const statusLines = statuses.map((status) => status.label);
      const tip = session.displayTitle
        + (session.cwd ? '\n' + session.cwd : '')
        + '\n' + absTime(effectiveUpdatedAt)
        + (statusLines.length > 0 ? '\n' + statusLines.join('\n') : '')
        + (taskLines.length > 0 ? '\n' + taskLines.join('\n') : '');
      return h('button', {
        type: 'button',
        className: 'drs-row' + (selected ? ' selected' : ''),
        title: tip,
        'data-drs-session-id': session.id,
        'data-drs-status': primaryStatus.state,
        'aria-current': selected ? 'true' : undefined,
        onClick: () => { ctx.uiWorkspace.openSession(session.id); },
      },
        // 与宿主 SessionNodeItem 同规则：非 idle 的主状态占行首槽位，
        // 只有 idle 才让位给活动定时任务钟标，二者不会同时出现。
        h('span', { className: 'drs-slot' }, showStatus ? h(SessionStatusDots, { statuses })
          : (markFacts.hasActive ? h(ScheduleMark, { facts: markFacts, t }) : null)),
        h('span', { className: 'drs-title' }, session.displayTitle),
        h('span', {
          className: 'drs-time',
          'aria-hidden': primaryStatus.trailingLabel === undefined ? undefined : true,
        }, primaryStatus.trailingLabel ?? timeLabel(effectiveUpdatedAt, now, t)),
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
      // 与工作区主列表共用同一 unified status 表：running、pendingInteraction、
      // completionUnread/Failed 都从这里来，避免插件另算一套过期状态。
      const status = ctx.uiSession?.sessionStatus;
      const statusSnapshot = useSyncExternalStore(
        status ? status.subscribe : NO_STATUS.subscribe,
        status ? status.getSnapshot : NO_STATUS.getSnapshot,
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
        const visible = rows.slice(0, LIMIT);
        // 只有最终可见的 10 行才投影状态和钟标，避免旧会话也做子智能体目录计算。
        const statusFactsBySession = new Map();
        const markFactsBySession = new Map();
        for (const s of visible) {
          statusFactsBySession.set(s.id, selectSessionStatusFacts(list, statusSnapshot, s.id));
          markFactsBySession.set(s.id, selectScheduleMarkFacts(scheduleSnapshot, s.id));
        }
        return { rows: visible, factsBySession, statusFactsBySession, markFactsBySession };
      }, [list, ws, scheduleSnapshot, statusSnapshot]);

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
            markFacts: recent.markFactsBySession.get(s.id) || EMPTY_SCHEDULE_MARK_FACTS,
            statusFacts: recent.statusFactsBySession.get(s.id) || EMPTY_SESSION_STATUS_FACTS,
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
      let disposed = false;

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
        if (disposed) return;
        const sp = document.querySelector('[data-sidebar-scrollport]');
        if (sp === null) {
          // 侧栏折叠成 56px 轨道 / 抽屉关闭：连 React root 一起卸载，
          // 再展开时重新 mount，OngoingLoader 的 layout effect 相位才会重算。
          if (root !== null) { const r = root; root = null; r.unmount(); }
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
      let frame = 0;
      const schedule = () => {
        if (queued || disposed) return;
        queued = true;
        frame = requestAnimationFrame(() => {
          queued = false;
          frame = 0;
          if (!disposed) place();
        });
      };
      const observer = new MutationObserver(schedule);
      observer.observe(document.body, { childList: true, subtree: true });
      cleanup.push(() => {
        disposed = true;
        if (frame !== 0) cancelAnimationFrame(frame);
        observer.disconnect();
      });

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
      // schedule/changed）；'uiSession:sessionStatus'：与工作区主列表同源的
      // running / pendingInteraction / completion 状态表。
      inject: [
        'locale', 'remote', 'remote.schedule', 'sessions', 'uiSession',
        'uiSession:sessionStatus', 'uiWorkspace', 'workspaces',
      ],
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
