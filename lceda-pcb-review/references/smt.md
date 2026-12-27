# SMT 送厂文件核对

先确认板、设计版本、装配版本、代贴面和手焊清单。使用同一批实际准备上传的 BOM 与 CPL。采集器的工程级 bom.csv 需先确认范围。多板逐板执行，禁止混用其他板的网表或校准。

```powershell
node scripts/audit-smt.mjs --board "bundle/boards/板目录" --bom "BOM.csv" --cpl "CPL.csv" --rules "rules.json" | Out-File -Encoding utf8 smt-audit.json
```

在技能目录运行，报告另存至工作目录，每板独立命名。默认读取板目录的 sch-netlist.json、pcb-netlist.json、pcb-geometry.json。若原理图网表只在包根目录，确认属于该板后追加 `--sch bundle/sch-netlist.json`。首次可省略 --rules 查看差异。脚本只读，不上传或改写工程。

支持 UTF-8 或带 BOM 的 UTF-16LE，逗号或制表符分列。嘉立创专业版 4.1.128 实测坐标 CSV 为 UTF-16LE 制表符格式。BOM 支持 Designator、Quantity、LCSC Part #、DNP，合并位号如 "R1,R2"。范围写法先展开。CPL 每行一个 Designator，Mid X、Mid Y 用 mm，Layer 用 Top/Bottom，Rotation 用度。其他单位、拼板、坐标轴镜像或特殊原点先依据导出设置转换并保留原件。记录号含表头，忽略空行。位号忽略大小写并保留前导零。

## 校准与排除示例

```json
{
  "exclude": {"R3":"DNP","J1":"HAND","H1":"MECHANICAL"},
  "mmTol": 0.01, "degTol": 0.1,
  "calibration": {
    "U1":{"dxMm":0,"dyMm":0,"sign":1,"zeroDeg":90,"source":"示例，替换为实际封装、料号、面别及预览证据"}
  }
}
```

示例数字仅演示格式。按实际导出精度设容差。排除项使用大写位号，须有装配清单依据，预期不进入这对代贴文件。若提供全量采购 BOM，先按装配计划另存代贴子集。MECHANICAL 允许只出现在一侧的板上结构，须逐项人工确认。若存在多个相互冲突的料号字段，保留原值并在人工确认前阻塞，不能只选与 BOM 一致的一列。名称含 NC 或未纳入 BOM 均不足以证明 DNP。

每个位号的预期中心为 PCB 坐标 mil × 0.0254 加已知原点及中心偏移 dxMm、dyMm。预期角度为 sign × PCB 角度 + zeroDeg，按 360° 折算。sign 取 1 或 -1，底层单独确认观察方向。偏移来源应独立于待核文件，禁止用实测差倒填。离线采集可能将缺失旋转记为 0，须复核原始记录。没有可靠依据时保留待核实。

## 复核与结论

退出码 2 表示输入不可用，1 表示存在差异或证据不足，0 表示 FILES_ALIGNED。details 中 lcsc 顺序为 SCH、PCB、几何、BOM。deltaRaw 为未经校准的 X、Y、角度差，residual 为校准后的差值。CONFLICT 表示数据冲突，UNVERIFIED 表示待核实。两者均需查明原因，不能直接据此判定实物贴反。缺资料时列明待补文件及位号。

Stage 3 对照原厂封装图、焊盘编号与实际 SMT 预览逐个确认 IC 的 Pin 1、二极管和 LED 阴极、电容极性、连接器开口及底面方向。无极性件可记录方向不敏感的依据。记录截图、面别、位号和结论。文件变更后重跑并更新预览。证据确证的缺陷按影响分级，待核实项保留阻塞。仅检查文件时说明尚未评估装配放行。
