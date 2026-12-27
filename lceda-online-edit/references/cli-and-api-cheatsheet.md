# JLCEDA Pro V4.1+ CLI & Extension API Cheatsheet

> 本文档所有 CLI 选项、API 签名、引入版本与行为边界均基于本机实测的 **`JLCEDA Pro 4.1.128`**（`cli-node.js`、`api-types.d.ts`、`lceda-pro doc api`、`docs/easyeda-format.md`）核验整理。不同补丁版本若有变化，以当前安装版本的 `doc api` 实时输出为准。

## 1. 版本能力基线矩阵（按本机文档实测）

| API / 能力 | 最低引入版本 | 说明 |
| :--- | :--- | :--- |
| `beginCommandGroup` / `commitCommandGroup` / `rollbackCommandGroup` / `undoLastCommandGroup` | `4.1.93` | PCB 命令组原子事务 |
| `PCB_Drc.checkDetailed` / `PCB_Drc.getDrcResult` / `PCB_Document.getRatlines` / `PCB_Layer.getStackup` | `4.1.93` | 展平 DRC、分页飞线、物理叠层 |
| `PCB_PrimitivePour.rebuildAllCopperRegions` / `rebuildCopperRegionsByLayer` | `4.1.103` | 批量重建铺铜 |
| `SCH_SourceDocument.waitForPersistReady` | `4.1.106` | Source 落盘等待（云端工程见第 4.2 节） |
| `SCH_Document.checkComponentOverlaps` / `SCH_Document.waitForAllDocsConsistent` | **`4.1.118`** | 原理图器件重叠初筛与文档一致性屏障 |

因此完整功能最低静态版本要求为 **`4.1.118`**；仅使用基础 PCB 事务与 DRC/飞线时，API 自 `4.1.93` 引入，工具基础支持基线为 `4.1.94`。在线执行命令（`inspect` / `snapshot` / `invoke` / `mark` / `unmark`）会在执行前自动执行版本门限预检。

## 2. Windows PowerShell 与 CLI 关键坑位

| 现象 / 坑位 | 根因 | 正确做法 |
| :--- | :--- | :--- |
| `$x = & lceda-pro doctor` 或 `> out.txt` 为空（常见于 Windows PowerShell 5.1） | `lceda-pro.exe` 为 GUI/CLI 双态程序，在 PowerShell 5.1 默认不会同步捕获其控制台输出 | 始终调用 `node scripts/lceda-ctl.mjs ...`，或在 PowerShell 中使用 `(& lceda-pro ... \| Out-String)` / `Start-Process -Wait -RedirectStandardOutput` |
| `invoke --code "..."` 报 `ENAMETOOLONG` 且无 JSON 返回 | Windows 命令行长度上限约 32 KB | 一律使用 `--code-file <script.js>`；`lceda-ctl.mjs invoke` 默认使用排他临时目录中的 `--code-file`，且当 `--args` 超过 8 KB 时自动内联注入 `__CLI__.args` |
| `invoke --args '[1,2]'` 报 `INVALID_ARGS` | `--args` 仅接受 JSON 对象；不传时 `__CLI__.args` 为 `undefined` | 传 JSON 对象如 `'{"ref":"R5"}'`，脚本中写 `const args = (__CLI__ && __CLI__.args) || {};` |
| `invoke` 返回 `ok: true` 但操作实际失败 | 顶层 `ok: true` 仅表示 JS 异步函数未抛异常 | 在脚本内主动校验业务返回值并 `throw` |
| `invoke` 超时报 `REQUEST_TIMEOUT` | CLI 放弃等待，但**编辑器内脚本并未中断，仍在后台运行** | **超时后严禁直接重试写操作**；先只读检查工程真实状态，必要时拆分操作并加大 `--timeout`（上限 `86400000` ms） |
| 一次性 Base64 回传大量高清截图爆缓冲 | `runCli` 的 `maxBuffer` 上限为 `64 MiB`，单次聚合多页大图易超限 | 大工程应分页/分板导出或降宽（如 `width: 1600`），避免单次 `invoke` 塞入过多超大 PNG |

## 3. 运行模式差异（`ONLINE` / `HALF_OFFLINE` / `OFFLINE`）

| 维度 | `ONLINE`（在线模式） | `HALF_OFFLINE`（半离线） | `OFFLINE`（纯离线） |
| :--- | :--- | :--- | :--- |
| `lceda-pro mode switch` | **不可切换**（既不能切出也不能切入） | 可在 `offline` ↔ `half_offline` 间切换 | 同左 |
| 工程存储位置 | 云端工程，无本地 `.eprj3` 文件夹 | 本地目录 `.eprj3`（双向同步） | 本地目录 `.eprj3` |
| 会话附着与关闭策略 | 附着 `origin: "user"` 窗口；**仅 `origin === "cli"` 允许关闭** | 仅允许关闭 `origin === "cli"` | 同左 |
| 文件落盘策略 | Base64 回传由 Node 写盘（不受 `SYS_FileSystem` 路径白名单限制） | Base64 或 `SYS_FileSystem.getProjectsPaths()` 授权目录 | 同左 |

## 4. 坐标系、单位与常用图层 ID

| 领域 | 单位 | 约定 |
| :--- | :--- | :--- |
| 原理图 / 符号（SCH） | **`0.01 inch`（10 mil）** | 原点左下角，Y 向上；API 角度逆时针为正 |
| PCB / 封装 | **`mil`** | `1 mm ≈ 39.3701 mil`；`IPCB_DrcViolation.position` 为 `mil`，但 `minDistance` / `clearance` 字段为 `10 mil`（换算 mil 需 `× 10`） |

常用 `EPCB_LayerId`（实测 `4.1.128`）：`TOP=1`, `BOTTOM=2`, `TOP_SILKSCREEN=3`, `BOTTOM_SILKSCREEN=4`, `TOP_SOLDER_MASK=5`, `BOTTOM_SOLDER_MASK=6`, `TOP_PASTE_MASK=7`, `BOTTOM_PASTE_MASK=8`, `BOARD_OUTLINE=11`, `MULTI=12`, `DOCUMENT=13`, `MECHANICAL=14`, `INNER_1=15..INNER_30=44`, `HOLE=47`, `RATLINE=57`。

## 5. 关键安全写图与读图 API 模式

### 5.1 严格文档激活与焦点恢复（必遵模式）

切页/切板时必须验证三步：**`openDocument` 有 `tabId` → `waitForDocumentReady` 为 `true` → `dmt_SelectControl.getCurrentDocumentInfo().uuid === targetUuid`**，并在 `try/finally` 中用 `activateDocument(initialTabId)` 恢复用户原焦点，防止某页打开失败时静默把上一张画布的数据张冠李戴。

### 5.2 PCB 原子命令组事务（含回读校验与回滚失败处理）

使用 `lceda-ctl.mjs invoke --session <id> --file op.js --tx-pcb "move-R5"` 自动包裹（脚本必须先按位号、ID 和预期属性回读断言，再 `return {ok:true, verified:true}`。缺标志触发回滚，禁止写死成功。下方手写事务与自动包装二选一；若 `rollbackCommandGroup` 返回 `false` 或抛错会显式抛出 `ROLLBACK_FAILED`）。完整手写模板：

```javascript
const tx = await eda.pcb_Document.beginCommandGroup('move-R5');
if (!tx || !tx.groupId) throw new Error('beginCommandGroup failed');
let committed = false;
try {
  const comps = await eda.pcb_PrimitiveComponent.getAll();
  const r5 = comps.find((c) => c.getState_Designator() === 'R5');
  if (!r5) throw new Error('Component R5 not found');
  await eda.pcb_PrimitiveComponent.modify(r5.getState_PrimitiveId(), { x: 1200, y: 800 });

  // 必须回读验证坐标是否真正生效
  const verify = (await eda.pcb_PrimitiveComponent.getAll()).find((c) => c.getState_Designator() === 'R5');
  if (!verify || verify.getState_X() !== 1200 || verify.getState_Y() !== 800) {
    throw new Error('Post-modify verification failed for R5');
  }
  const ok = await eda.pcb_Document.commitCommandGroup(tx.groupId);
  if (!ok) throw new Error('commitCommandGroup returned false');
  committed = true;
  return { moved: 'R5', x: verify.getState_X(), y: verify.getState_Y() };
} catch (err) {
  if (!committed) {
    const rb = await eda.pcb_Document.rollbackCommandGroup(tx.groupId).catch(() => false);
    if (!rb) throw new Error('ROLLBACK_FAILED after error: ' + err.message);
  }
  throw err;
}
```

### 5.3 SCH Source API 屏障语义

- `SCH_SourceDocument.waitForPersistReady({ projectId, timeoutMs })`：**仅适用于本地 `.eprj3` 文件夹同步落盘**；在云端在线工程上会返回 `notApplicable: true`，**不能单凭它证明云端已持久化保存**。
- `SCH_Document.save()` + `SCH_Document.waitForAllDocsConsistent({ timeoutMs: 60000 })`：等待画布与拓扑重建；必须校验返回值 `res && res.ok === true`（超时不会抛错，而是返回 `{ ok: false }`）。仅在原理图编辑器激活时可用。

### 5.4 高频实测 API 关键注意点

- **多页防漏页**：`eda.sch_PrimitiveComponent.getAll(undefined, true)` 不会主动加载未打开图页，必须逐页激活验证就绪。
- **器件引脚 / 焊盘**：
  - SCH：`await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(primitiveId)` → 返回 **`ISCH_PrimitiveComponentPin[]`**（注意引脚类型 getter 为小写 `getState_pinType()`）。
  - PCB：`eda.pcb_PrimitivePad.getAll()` **默认不含封装内嵌图元**；要获取所有器件封装焊盘必须逐器件调用 `await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(compId)`（返回 `IPCB_PrimitiveComponentPad[]`）。
- **网表导出**：`SCH_Netlist.getNetlist` 已 `@deprecated`，首选 `eda.sch_ManufactureData.getNetlistFile('netlist', 'JLCEDA')` + `await file.text()`。
- **PCB DRC 状态机**：`IPCB_DrcResult.state` 共 5 种状态：`passed` / `failed` / `incomplete` / `checking` / `notChecked`。仅 `state === 'passed' && failedItems === 0 && totalCount === 0` 可视为通过；`checkDetailed` 抛 `INCOMPLETE_RESULT` 时严禁混入历史 `getDrcResult()` 当作本次通过结果；违规坐标字段为 **`violation.position.x / violation.position.y`**。
- **差分对返回形态**：`PCB_Drc.getAllDifferentialPairs()` 可返回数组或键值对象，消费端必须兼容两种形态。
- **铺铜重建**：`eda.pcb_PrimitivePour.rebuildAllCopperRegions()` / `rebuildCopperRegionsByLayer(layer)`（`4.1.103+`）。
