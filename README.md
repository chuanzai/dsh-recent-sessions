# dsh-recent-sessions

DeepSeek Harness (DSH) 侧边栏插件：在「工作区」区段上方插入一个可折叠的**「最近的会话」**列表。

- 跨全部工作区，按 `updatedAt` 倒序取前 10 条；
- 排除空白 New Session、subagent 会话与归档会话；
- 点击行直达该会话；
- 折叠状态存 localStorage，默认展开；
- 行首状态与「工作区」主列表同源同优先级：等待审批 / 计划待审 / 等待回答、运行中、子智能体运行中、未读完成 / 运行失败；待交互状态还会显示紧凑 trailing label；
- 只有空闲会话才显示活动定时任务的行首时钟标，避免与状态点同时出现；钟标与主列表一样只统计固定 `target.sessionId`。recent 列表的排序和 tooltip 保留广义活动任务投递（`involvedSessionIds` / `new` 目标），排序时间仍取 `max(列表 updatedAt, 最新投递时间)`。

## 结构

| 文件 | 说明 |
| --- | --- |
| `index.js` | host 半：空 `apply()`，仅占 bundle 行 |
| `client.js` | client 半：全部 UI（DOM 插入 + 独立 React root，`useSyncExternalStore` 订阅宿主数据） |
| `cordis.patch.yml` | bundle patch，把插件插入侧边栏 |
| `icon.svg` | 插件图标 |

## 安装

将本目录放入 DSH profile 的插件目录，或在 profile 配置中以 bundle 方式引入 `cordis.patch.yml`（`@local/dsh-recent-sessions`）。