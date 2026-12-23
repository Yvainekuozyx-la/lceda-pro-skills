# lceda-pro-skills

面向 **嘉立创 EDA 专业版（JLCEDA Pro / EasyEDA Pro V4.1+）** 的两套开源 AI Agent Skills，适用于 **Antigravity / Codex / Claude Code** 等支持 `~/.agents/skills/` 规范的编程与硬件辅助 Agent：

1. **`lceda-online-edit`**：嘉立创 EDA 专业版桌面客户端 **在线模式原生 CLI 读图、批注与安全改图规范**。
2. **`lceda-pcb-review`**：嘉立创 EDA 专业版 **原理图与 PCB 四阶段深度审板 SOP**（结构化网表提取 + 确定性规则审计 + Datasheet 逐脚核对 + Layout/SI/PI/DFM 审查）。

---

## 目录结构

```text
lceda-pro-skills/
├── lceda-online-edit/
│   ├── SKILL.md
│   ├── references/
│   │   └── cli-and-api-cheatsheet.md
│   ├── scripts/
│   │   └── lceda-ctl.mjs
│   └── test/
│       └── lceda-ctl.test.mjs
└── lceda-pcb-review/
    ├── SKILL.md
    ├── references/
    │   ├── datasheet-pin-checklist.md
    │   ├── layout-si-pi-dfm-jlc.md
    │   └── report-template.md
    ├── scripts/
    │   ├── extract-bundle.mjs
    │   └── audit-bundle.mjs
    └── test/
        └── review-pipeline.test.mjs
```

---

## 核心特性

### 1. `lceda-online-edit`
- **保护用户 GUI 会话**：`session close` 严格白名单，仅允许关闭 `origin === "cli"` 会话，绝不销毁用户手动打开的窗口。
- **改前快照与完整性门控**：落盘 `lceda-online-snapshot/1` 基线并输出 `baselineComplete` 状态。
- **激活校验与中途焦点防漂移**：切换文档后校验 `tabId`、`waitForDocumentReady` 与 `uuid`，关键异步步骤前后持续检测 `__assertStillActive()` 并显式回报 `focusRestore`。
- **PCB 原子事务与一致性屏障**：支持 `--tx-pcb` 命令组事务（业务失败/提交失败/回滚失败显式报错）。
- **应用层静态护栏**：拦截下单 API、动态属性/Unicode 转义/解构/反射绕过，以及未显式授权的破坏性 API。
- **Windows PowerShell 兼容**：底层使用 Node `spawnSync` 捕获 `lceda-pro` stdout，规避 PowerShell 5.1 重定向为空的问题。

### 2. `lceda-pcb-review`
- **双源采集（`lceda-review-bundle/2`）**：
  - 在线模式：通过 `DMT_Board.getAllBoardsInfo()` 建立多板与所属原理图映射，逐页/逐板隔离采集，追踪逐器件封装焊盘失败数。
  - 离线模式：独立只读解析 `.eprj3` / `.esch2` / `.epcb2` V3 增量日志（严格区分官方删除 `||""` 与截断损坏行），完整保留多焊盘冲突 `physicalPads`。
- **五态证据交叉防伪门控**：不盲信元数据，交叉核验真实文件存在性、`meta.pcbCount`、SCH/PCB DRC 一致性、飞线 `total/hasMore/items` 一致性。
- **确定性机械预检**：双向 SCH↔PCB 差异、重复位号/跨型号冲突、Type-C CC 连接器角色限定与 5.1 kΩ Rd 阻值检查、I2C 上拉检查、铜层走线与圆弧 DFM、嘉立创 2/4/6 层三档工艺基线（`0.15/0.25 mm` 过孔归为经济档 `P1`，8+ 层/未知叠层诚实标为 `UNVERIFIED`）。
- **目标核验画布标定**：输出按板隔离的 `markers/<board-key>.json`（仅附 `projectUuid` / `documentUuid`，不固化过期 `tabId`）。

---

## 环境要求与安装

- **Node.js**：>= 18（使用内置 `node:test` 运行回归测试）
- **嘉立创 EDA 专业版桌面客户端**：
  - 基础 API（命令组/DRC/飞线/叠层）：`>= 4.1.94`
  - 完整能力（重叠检测/文档一致性屏障）：`>= 4.1.118`

将本仓库中的两个目录复制到你的 Agent Skills 目录（例如 `~/.agents/skills/`）：

```bash
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
cp -r lceda-pro-skills/lceda-online-edit ~/.agents/skills/
cp -r lceda-pro-skills/lceda-pcb-review ~/.agents/skills/
```

Windows PowerShell：

```powershell
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
Copy-Item -Recurse -Force .\lceda-pro-skills\lceda-online-edit "$HOME\.agents\skills\"
Copy-Item -Recurse -Force .\lceda-pro-skills\lceda-pcb-review "$HOME\.agents\skills\"
```

---

## 快速使用

```bash
# 1. 环境体检与会话列表
node ~/.agents/skills/lceda-online-edit/scripts/lceda-ctl.mjs doctor
node ~/.agents/skills/lceda-online-edit/scripts/lceda-ctl.mjs sessions

# 2. 在线全量采集审查包（纯只读）
node ~/.agents/skills/lceda-pcb-review/scripts/extract-bundle.mjs --session <sessionId> --out ./review-bundle

# 3. 离线 .eprj3 目录只读采集
node ~/.agents/skills/lceda-pcb-review/scripts/extract-bundle.mjs --eprj3 <projectDir> --out ./review-bundle

# 4. 运行确定性机械审计
node ~/.agents/skills/lceda-pcb-review/scripts/audit-bundle.mjs --bundle ./review-bundle --out ./audit --layers 2 --profile jlc-basic
```

---

## 运行单元测试

```bash
node --test lceda-online-edit/test/lceda-ctl.test.mjs lceda-pcb-review/test/review-pipeline.test.mjs
```

> **验证状态说明**：
> - **已实测通过（单元测试）**：两套 Skill 的离线逻辑、V3 解码、静态护栏、五态证据门控、多板隔离与回归测试已全部通过本地 `node --test`（**19/19 PASS**）。
> - **已实测通过（`JLCEDA Pro 4.1.128.eafc08c8` 真机无头 CLI 联调，`HALF_OFFLINE` 模式）**：
>   - **基础全链路（`SmokeBoard`）**：`doc` → `doctor` → `sessions` → `inspect` → `snapshot`（`baselineComplete: true`，产出原理图与 PCB 截图）→ `extract-bundle` → `audit-bundle`（正确阻断空网表）→ `mark`/`unmark` → `close --destroy`。
>   - **PCB 原子事务与双路径回滚（`FullSmokeBoard`）**：`--tx-pcb` 成功提交 2 线 + 2 孔 + 2 焊盘（`committed: true`）；随后分别执行**抛错回滚**（组内已创建至 3 线 3 孔后抛错）与 **`return false` 回滚**（触发 `TX_BUSINESS_FAILURE`），回读确认精确回到 2 线 2 孔 2 焊盘，完整保留先前提交且零脏残留；同时验证了 `extract-bundle` → `audit-bundle` 对 `0.15/0.25 mm` 过孔分级为 `P1` 经济档、对 `4 mil` 过孔与 `2.5 mil` 铜线分级为 `P0`，并将 7 个问题坐标实时标定到画布后清除。
>   - **多器件带封装焊盘审板（`blink.eprj3`）**：在线提取 `schNetlist`（3 器件 / 3 网络）、`pcbNetlist`（3 器件，SCH↔PCB 6 脚零差异）、封装级 `componentPads`（`COMPLETE`，6/6 焊盘，0 失败）、9 段走线、2 过孔、`schConsistent`/`schDrc`/`pcbDrc`/`ratlines` 全 `COMPLETE`，零 `BLOCKER` 零误报；离线 `.eprj3` 提取正确解码官方 `PAD_NET` 且修复了真实 `.epcb2` 带尾随 `|` 的空正文记录（`|||`, `parseErrorCount: 0`）。
> - **待进一步验证**：真实 `ONLINE` 云端模式工程联调与复杂多板（2+ 块 PCB 含独立子原理图）真机实测。

---

## License

MIT
