# 更新日志 / Changelog

## v2.0.0 — 2026-12-28 · 统一入口、交互演示、CI 与文档重构

### 中文
- **统一编排总入口**：新增 `lceda-pcb-review/scripts/review.mjs`（支持 `run`、`init-spec`、`init-smt-rules`、`demo`），一条命令串联采集/导入、机械审计、SMT 核对与本地交互式 HTML 报告，并保留全部阻断门控。
- **零安装 10 秒体验**：新增 `npm run demo` 合成脱敏 `DemoPowerMcu` 板卡演示，附真实渲染预览图 `docs/images/demo-report.png`。
- **工程基建与跨端同步**：新增根目录 `package.json`（`npm test` / `npm run demo` / `npm run sync`）、跨平台同步脚本 `scripts/sync-skills.mjs` 及 `.github/workflows/test.yml`（Windows + Ubuntu 自动跑 Node + Python 回归与 Demo 冒烟）。
- **文档收口**：重构瘦身 `lceda-pcb-review/SKILL.md`（消除叠补丁并补齐完整 15 脚本矩阵），全面整合中英文 `README.md` / `README.en.md` 与 `v2.0.0` 验证状态矩阵。
- **回归测试**：新增 `review-cli.test.mjs`（6 项），总计 **97/97 PASS**（93 Node.js + 4 Python）。

### English
- Added unified orchestrator `lceda-pcb-review/scripts/review.mjs` (`run`, `init-spec`, `init-smt-rules`, `demo`) with scaffold generators and a 100% synthetic `DemoPowerMcu` interactive HTML report.
- Added `package.json`, `scripts/sync-skills.mjs`, `.github/workflows/test.yml` (Windows + Ubuntu CI), and `docs/images/demo-report.png`.
- Streamlined `lceda-pcb-review/SKILL.md` and consolidated bilingual `README.md` / `README.en.md`.
- Added 6 CLI tests in `review-cli.test.mjs` (**97/97 passing**: 93 Node.js + 4 Python).

## 多页与实物参数 / Multi-page and physical evidence

- 新增跨页和多单元核查、镜像变换、自动网名复核、手册冲突提示、铺铜投影和阻抗参数导出。旧版采集缺少实际填充时请重新采集。
- Added PDF row evidence, solid-fill sampling, solver input export and identifier checks. No live solver guarantee. Eight additional regressions, 87 Node and 4 Python tests.

## 离线网表与差分分支 / Offline netlists and differential branches

- 新增 JLCEDA .enet 初审。修复字符串 no、false 和带空格装配字段的读取。空网与非空网的同脚冲突保留。增加禁接脚、相似电源名与 LED 串联支路复核。
- Replaced midpoint sampling with closest same-layer straight segments. Added explicit alternative endpoints, branch measurements, projected via offsets and conservative rejection of ambiguous paths.
- 新增 10 项回归 / 10 additional regressions. 79 Node + 4 Python. See the engineering guides for external references.

## 客户端符号与静态连通性 / Client symbols and static connectivity

- 新增 pin-evidence.mjs 和 --evidence，校验库、板和采集来源。静态复算支持两种 Y 轴、直角旋转、网络端口和显式 NC。截断库重新读取一次，仍有问题则保留未验证。多标签网络保留全部标签。
- Added capture-bound evidence and read-only library lookup. Reconstructs endpoint sets independently, separates explicit NC and flags aliases. Eight additional regressions cover rotation, junctions, split and incomplete library records, capture binding, NC and net identity.
- 实测 / Replay: 55 components, 186 pins, 41 nets, 10 isolated pins. A second 32-pin project had 22 connected pins and 10 explicit NC. 69 Node + 4 Python tests. No factory approval inferred.

## 交互式工程复核 / Interactive design review

- 新增需求与上下拉核查、用电工况和降额、走线投影与机构包围盒检查。支持本地 HTML 定位、勾选导出及同板增量比较。
- Added design-review.mjs with evidence filters, local board map, manual checklist export and per-board comparison. Estimates depend on supplied conditions and geometry. No change to production approval.
- 61 Node + 4 Python tests. Replayed three design captures and nine PD export fault cases. Analog and power calculations also use synthetic test parameters.

## 2026-12-27 · 桌面复核 / Client replay

- 新增中文技能触发说明。Windows 上实测反重力 2.43.1 空白窗口刷新后可见新版简介。Verified Antigravity picker metadata after refreshing a blank window on Windows.

- 解析封装与器件文档，分离封装过孔，修正底层变换，按板对照焊盘及网络。对明确的分立 MOS 和连接器减少 IC 去耦误报。
- Compare client and V3 pad anchors, normalize equivalent rotations, report canvas-relative Mid and Ref differences and flag non-SMD rows. Keep client DRC and manual production approval separate.
- 桌面 4.1.128 副本验证提交、回滚与恢复。三块设计共 379 焊盘。52 Node + 4 Python tests. No physical assembly or authenticated receipt test.

## 2026-12-27 · 工程复核与证据校验 / Engineering and evidence checks

- 修复板级空网表、跨板引脚与去耦、缺失 DRC、飞线及几何、NC 误判、旧标记清理。采集仅写空目录，事务须回读后明确返回两个成功标志。
- Add V3 archive import, three net sources, pin evidence, functional groups, regulator paths, thermal and analog estimates, alternative checks and per-reference changes.
- SMT 新增原文件摘要、MPN、同象限方向和清单一致性检查。手焊方向独立复核。旧报告须重建。
- Breaking changes include fresh capture destinations, explicit tx flags, and hashed evidence. 46 Node and 4 Python tests. Real exports and registered preview landmarks replayed. No authenticated production approval was available.

## 2026-12-27 · 入库修复 / Calibration export fix

- 工程确认须有同板、同版本、同图的人工确认凭据。自动确认、待确认、清单重复或漏项阻塞导出。旧记录缺凭据需重新核实。
- Require matching manual approval metadata and a complete checklist. Reject automatic approval, pending reviews, missing references and duplicates. Existing evidence requires a receipt before export.

## 2026-12-27 · 工程确认 / Engineering evidence

- 增加官方零度依据、编带行解析、图像标记核对、预览分级及人工确认后导出校准记录。新增五项回归，包含官方预览案例。
- Added zero-orientation references, tape row parsing, landmark comparisons, preview classification and confirmed calibration export. Five new regression tests include an official preview replay.

## 2026-12-27 · 视觉复核与旋转记录 / Visual review and rotation records

- 新增独立旋转记录库、位号范围与分号表格、逐位号 JSON 和 Markdown 清单、AI 视觉核对步骤。扩展回归测试覆盖错误范围、重复记录和面别隔离。
- Added a scoped rotation library, reference ranges, semicolon input, JSON and Markdown checklists and agent-assisted visual review. Regression cases cover invalid ranges, duplicate records and side isolation.

## 2026-12-27 · SMT 送厂文件核对 / Assembly file checks

### 中文

- 四阶段审板新增按板运行的 BOM/CPL 检查和报告表格。支持合并位号、数量、料号、装配排除项、面别、中心偏移及旋转角核对。
- 支持嘉立创专业版导出的制表符分列文件和带 BOM 的 UTF-16LE 坐标文件。
- 新增编码、角度换算及九种异常回归用例。文件对齐后仍需复核实物方向和贴片预览。

### English

- Added a per-board BOM/CPL audit and reporting table to the four-stage review. Checks cover grouped references, quantities, part numbers, assembly exclusions, side, position and rotation.
- Added support for tab-separated exports and UTF-16LE placement files with a byte order mark.
- Added regression coverage for encoding, angle normalization and nine fault cases. File alignment still requires a separate orientation review in the assembly preview.
