# 更新日志 / Changelog

## 2026-12-27 · SMT 送厂文件核对 / Assembly file checks

### 中文

- 四阶段审板新增按板运行的 BOM/CPL 检查和报告表格。支持合并位号、数量、料号、装配排除项、面别、中心偏移及旋转角核对。
- 支持嘉立创专业版导出的制表符分列文件和带 BOM 的 UTF-16LE 坐标文件。
- 新增编码、角度换算及九种异常回归用例。文件对齐后仍需复核实物方向和贴片预览。

### English

- Added a per-board BOM/CPL audit and reporting table to the four-stage review. Checks cover grouped references, quantities, part numbers, assembly exclusions, side, position and rotation.
- Added support for tab-separated exports and UTF-16LE placement files with a byte order mark.
- Added regression coverage for encoding, angle normalization and nine fault cases. File alignment still requires a separate orientation review in the assembly preview.
