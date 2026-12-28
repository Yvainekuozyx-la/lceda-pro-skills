# 工程复核速查

[English](engineering.en.md)

## 只有原理图网表

```bash
node lceda-pcb-review/scripts/enet-review.mjs board.enet new-report.json
```

输入为 JLCEDA 导出的 components / pinInfoMap JSON。输出路径必须不存在。退出 1 时检查重复位号、同脚冲突或读取错误。退出 0 仍应查看所有 REVIEW。网名相近只提醒，LED 仅寻找独占两端节点的串联电阻候选。只有 SCH 时不证明 PCB 正确。完整板检查另核电阻和 LED 对应的焊盘网络。即使找到支路，也应确认装配、阻值、电流与极性。

## 多组端点

把下列字段合入 spec.json。示例脚号必须按实际器件替换。主路径取 signals，附加路径依次编号 #1、#2。可在 pair 中指定有依据的 maxSkewMm。

```json
{
  "signals":[{"net":"DP","ends":["J1.A6","U1.2"]},{"net":"DN","ends":["J1.A7","U1.3"]}],
  "pairs":[{"a":"DP","b":"DN","alternates":[{"ends":[["J1.B6","U1.2"],["J1.B7","U1.3"]]}]}]
}
```

单网信号路径仍要求无分支。差分项允许外层直线树形网络。BRANCH_ONLY 只计算指定端点间的唯一路径。PROJECTED 表示全网存在偏心通孔，孔中心投影必须唯一且位于走线半宽和孔盘半径内。输出 offsets，忽略竖直长度与偏心距离。环路、断线、悬枝、同网铺铜、圆弧、盲埋孔或锚点不明时不推算。间距仅计同层直线段，含端点和交叉，不计过孔、圆弧和焊盘。不得用该值代替 DRC 或阻抗求解。

## 参考项目

按下列开源项目的思路独立实现。无需安装它们。

- [easyeda/easyeda-enhanced-pcb-skill · Apache-2.0](https://github.com/easyeda/easyeda-enhanced-pcb-skill/blob/main/references/hs-tools.md) — endpoint scopes and branches
- [easyeda/easyeda-schematic-review-skill · Apache-2.0](https://github.com/easyeda/easyeda-schematic-review-skill/blob/main/scripts/lint.mjs) — pin-name boundaries and review evidence
- [Jean-Valjean-dev/lceda-review · MIT](https://github.com/Jean-Valjean-dev/lceda-review) — rail names, LED topology and public sample-board.enet

## 手册和物理证据

按下方流程采集后运行。--pdf 和 --solver 可分别省略。使用有文本层的 PDF，路径相对 jobs.json。各行依次为页码（从 1 起）、上下边界、脚号列左右边界、名称列左右边界。单位为 PDF 点，按词左上角取样。须核对型号后缀、列位置、表头、缺行和脚注。图片、跨行和版本歧义需人工核查。spec.devices 保留型号与来源。

```bash
python -m pip install pymupdf
python lceda-pcb-review/scripts/datasheet-pins.py jobs.json pdf.json
node lceda-pcb-review/scripts/design-review.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --spec spec.json --evidence pins.json --pdf pdf.json --solver solver.json --out fresh
```

`jobs.json`

```json
{"U1":{"pdf":"vendor.pdf","mpn":"EXACT-MODEL","tables":[[3,100,300,50,90,100,150]]}}
```

每页坐标隔离，以同名显式网络跨页关联。多单元要求器件和符号相同、单元不同且脚号不重叠。AUTO_NAME_REVIEW 仅表示端点相同而自动编号有变化。

spec.fillScale 是轮廓坐标转 mil 的倍率，仅允许 1 或 10。请按已知板框及孔位核实，不确定则省略。两层默认对侧，多层在 signals 条目中用 referenceLayers 映射信号层 ID 到相邻参考层 ID。按不超过 2 mil 步距采样直线，圆弧折线化，只含实心填充及孔洞。未覆盖不证明回流中断，须另查地走线、过孔、孤岛及重铺状态。

impedance.json 含工程叠层和最长平行段。按官方网页确认板厂叠层和阻焊参数。--solver 接受下方示例结构的 forward.request / response，检查 UUID、参数标识、模型和结果有效位。示例标识不同应拒绝。即使几何部分吻合也不证明实际阻抗。不可公开上传私有输入。

[JLCPCB calculator](https://jlcpcb.com/pcb-impedance-calculator/) · [solver example](https://github.com/c123178/easyeda-pro-production-skills/blob/main/skills/easyeda-api/references/jlc-7628-50ohm-evidence.json) · [EasyEDA units](https://github.com/easyeda/easyeda-eprj3-skill) · [copper workflow](https://github.com/easyeda/easyeda-enhanced-pcb-skill/blob/main/references/power-partition.md)


## 同一原理图优先流程

先按下节完成导入、客户端采集与 audit-bundle。保持同一工程副本会话打开，替换目录和会话 ID。使用 Node 20+、可执行的 python 3 和同级 lceda-online-edit。客户端须有下载库权限。两步使用同一份 SCH，若在板目录，请同时指定 --sch。

```bash
node lceda-pcb-review/scripts/pin-evidence.mjs --dir project --board capture/boards/01-main --session SESSION_ID --out pins.json
node lceda-pcb-review/scripts/design-review.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --spec spec.json --mechanical client-report/mechanical-audit.json --evidence pins.json --out review
```

不传 --session 只做几何复算。--evidence 与 --static 二选一。pins.json 含工程摘要、库 UUID、库文件摘要和静态网络，请本地保存。报告校验采集摘要，不能证明文件未被人为篡改。库是当前版本，需与工程版本对照。外部库失败不回填。手册型号、页码和脚名仍需提供。

支持同一原理图多页、镜像和直角旋转。独立标签、层次端口和歧义单元请手工比对。匿名网络只在完整端点集一致且至少两脚时关联客户端自动名。多标签保留复核。EXPLICIT_NC 要求静态明确标记、SCH 同意、无接线且 PCB 与焊盘为空，逐脚核实手册是否允许。MATCH 不证明功能正确。

## 导入和比对

```bash
python lceda-pcb-review/scripts/import-epro2.py board.epro2 --out fresh
node lceda-pcb-review/scripts/audit-bundle.mjs --bundle fresh --out report
node lceda-pcb-review/scripts/engineering.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --static static.json --spec spec.json > current.json
node lceda-pcb-review/scripts/engineering.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --static static.json --spec spec.json --previous current.json > next.json
```

前两条处理未加密 V3 导出，支持 .epru 合并记录与含 DOCHEAD 的 .esch2、.epcb2。限制 5000 条目、解压总量 256 MiB。只在空目录采集。核对 meta.json 的 documents 和 archiveSha256。离线可还原支持的封装焊盘锚点，不代替客户端 DRC。只看到文档数不能推断电气连接完整。

后两条用于另行采集的同版工程。按实际目录替换 capture 和板名。多板使用各板对应的 SCH 和静态页。除 --board 外参数可选，JSON 用 UTF-8，Windows PowerShell 5.1 请用管道接 Set-Content -Encoding utf8 代替重定向。static.json 示例为 `[{"nets":[{"name":"VCC","pins":[{"ref":"U1","num":"16","name":"VDD"}]}]}]`。按位号、脚号、网络名精确比对。重复、别名和跨页同名须复查，缺失或悬空为 UNVERIFIED。引脚表另核手册、库、SCH 名称和 PCB 焊盘网络。MATCH 只表示给定输入一致，资料来源须人工核实。

## 客户端复核

用 extract-bundle.mjs --session 采集同版工程，替换下面的示例目录。按板选用对应原理图。核对成功也要独立审查客户端报告。具备独立校准时再加 --rules。

```bash
node lceda-pcb-review/scripts/check-client.mjs --offline fresh/boards/01-PCB-1 --client capture/boards/01-PCB1
node lceda-pcb-review/scripts/audit-bundle.mjs --bundle capture --out client-report
node lceda-pcb-review/scripts/audit-smt.mjs --board capture/boards/01-PCB1 --sch capture/sch-netlist.json --offline fresh/boards/01-PCB-1 --bom capture/bom.csv --cpl placement.csv
```

按板 UUID、器件及焊盘 ID、脚号、网络、层和坐标逐一比对，角度按 360° 取模。按客户端显示精度允许每轴 0.05 mil。底层先翻转封装局部 Y 再旋转。使用 Footprint 或 Device 元数据，无法映射或焊盘偏移超过 0.02 mil 时标未解决。两者都是脚本阈值，不是工厂公差。PLACEMENT_MATCH 不涵盖走线、DRC 和生产批准。canvasCheck 按画布原点分列中心与参考点残差，单位 mm。SMD=No 需对照装配清单，不能直接认定不贴。禁止把测量差写入校准库。

## spec.json 示例

```json
{
  "devices":{"U1":{"mpn":"EXAMPLE","source":"manual p.3","librarySource":"symbol rev A","datasheet":{"1":"IN","2":"OUT"},"library":{"1":"IN","2":"OUT"}}},
  "rails":[{"ref":"U1","input":"VIN","output":"3V3","kind":"LDO","vin":5,"vout":3.3,"limitA":0.5,"loads":[{"ref":"U2","amps":0.2}],"thetaJA":70,"ambientC":40,"maxC":125,"source":"example"}],
  "analog":[
    {"ref":"R1","kind":"RC","ohms":1000,"farads":1e-6,"source":"example"},
    {"ref":"U3","kind":"noninverting","rf":9000,"rg":1000,"gbwHz":1000000,"source":"example"},
    {"ref":"U2","kind":"ADC","bits":12,"vref":3.3,"inputV":2,"source":"example"},
    {"ref":"Y1","kind":"crystal","caps":["C1","C2"],"strayPf":2,"source":"example"}
  ],
  "alternatives":[{"ref":"U1","mpn":"OTHER","source":"example","footprint":"SOT","pins":{"1":"IN","2":"OUT"},"requiredV":5,"requiredA":0.5,"maxV":6,"maxA":1}]
}
```

- groups 和 powerNets 按名称推断。逐级核对 rails.chain 和实际供电方向，循环与多源须复查。每级单列负载，包括下游稳压器输入，不会自动估算效率或补齐漏项。电流余量为限值减负载和，LDO 近似损耗为压差乘电流，结温为环境温度加损耗乘热阻。核对压差余量、静态电流、瞬态和实际散热。
- RC 单极点、非反相运放增益与带宽、单极 ADC 步长按输入模型估算，须另核拓扑和元件容差。晶振两端各有一颗接地电容时，按标称 pF 串联加寄生估算。替代件只筛封装、脚表和上限，仍须核对推荐条件、时序、温度和供货。
- changes 对比同板同口径的器件身份、坐标角度层面和引脚。走线、覆铜和模型变化须另审。每版重跑全检，禁止仅凭空差异放行。SMT 登记须按凭据规则重新生成摘要。

## 实测来源

[ESP32-S3](https://github.com/11cookies11/esp32s3-usb-devboard) · [PD exports](https://github.com/ihsan-sa/hwde-boards/tree/74c399456bf01568d588eaf547c1cad205bb5082/PCB-0016-A_pd-trigger-lite) · [JLCPCB preview](https://github.com/JLCPCB/JLCPCB-SMT-Assembly-Components-orientation-fix) · [SMT](placement.md)

ESP32 归档读出 8 页、1 板、45 个器件。PD 板由 KiCad 工程转入，以 LCSC 字段为准，11 个贴装位与 4 个排除位按原生导出约定对齐。另一个 LCSC Part 字段有 6 处差异，采购仍须核实。官方图例只回放标记坐标，不能证明生产确认。

## 反重力更新后如何确认生效

在 Antigravity App 2.43.1 的空白对话输入 `/lceda`，无需发送。若仍显示旧简介，先保存草稿，在空白窗口用 Ctrl+R 刷新，再查列表。实测新版 lceda-pcb-review 简介开头为“嘉立创专业版审板、V3 焊盘与客户端比对、BOM/CPL 原点核查”。列表证明应用已读到新版技能元数据，旧对话的上下文可能仍保留原有指令。若有同名副本，核对[官方技能目录优先级](https://antigravity.google/docs/skills/)。

## 交互审板

```bash
node lceda-pcb-review/scripts/design-review.mjs --board capture/boards/01-main --sch capture/sch-netlist.json --spec spec.json --static static.json --mechanical client-report/mechanical-audit.json --out review
```

本地打开 review/index.html，可按分组、状态和关键词筛选，点击带坐标的条目定位。打印只含当前筛选列表。刷新前导出勾选记录，勾选不修改原结论。HTML、JSON 含工程数据，勿公开。地图只画直线段与焊盘锚点。

必须传 --board 与 --out，用新目录。其他文件取同版同板。--previous 接收同板 design/1 的 review.json，几何数组顺序变化也会提示。主审查和 SMT 仍需单独执行。

将[合成示例](review.example.json)中的字段按需加到已有 spec，所有参数要更换成有依据的设计值。未提供的专项不推定通过。

- requirements 绑定需求、型号、脚号及可选网络，required 未指定时保留待核。pinRules 可检查 net、nc 或两端上拉下拉的位号、阻值原文和目标电源。limits 用相同单位输入边界和实际值，按手册区分推荐值与绝对额定值。
- loads 支持 resistive、mos 和 diode。占空比 0～1，参数用 V、A、Ω、W。MOS 导通损耗需写明实际栅压和温度条件。modes.volts 是各工况假设节点电压，配合 mos 脚号及驱动阈值，仅推断静态偏置。不自动抓取手册，不做瞬态求解。
- signals.ends 为两个 位号.脚号，仅连续无分支直线网络给平面长度，不含孔深。pairs 另算指定分支和全网同层直线最小铜边间距。回流孔和 clearances 为投影距离，单位 mm。loops 按给定顺序计算锚点多边形。zones 为已知参考面缝隙或禁布矩形，用板坐标 mil，检查线段中心投影。不推断铺铜连通或阻抗。
- bodies 为已按实际方向换算的轴对齐包围盒，以器件锚点为中心，尺寸及可用高度 room 用 mm。mounts 列出固定片供人工核对。以上不替代 STEP 干涉、实物和生产确认。
