# 零度、包装与工程确认 / Placement evidence

- [嘉立创零度规范](https://www.jlc.com/portal/server_guide_4074.html) 建议按器件包装方向定义封装零度。逐一核对订货后缀、封装、定位孔、送料箭头、顶视或底视和极性标志。不得将包装象限直接换算成 CPL 角度。
- [TI xx555 Rev K](https://www.ti.com/lit/ds/symlink/ne555.pdf) PDF 第 24 页编带表中 NE555DR、SOIC D、8 脚的 Pin1 Quadrant 为 Q1。按该页示意图解释。其他版本重新核对。程序只解析 TI 风格扁平文本行，其他表格由视觉 Agent 打开原页，记录图号和方向到 manualPackaging 并省略 table。冲突行不得跳过。
- [嘉立创坐标说明](https://www.jlc.com/portal/q7i53182.html) 和 [JLCPCB 确认说明](https://jlcpcb.com/help/article/how-to-check-and-confirm-parts-placement-before-assembly) 区分自动预览与工程处理后的确认资料。普通预览即使修正也标 PREVIEW。仅同版且明确用于生产确认的工程图可标 ENGINEERING。
- [官方图例](https://github.com/JLCPCB/JLCPCB-SMT-Assembly-Components-orientation-fix) 的 U1 角度差和 R2 坐标差仅用于回归，不能推广为通用偏移。未附完整工厂偏移表。

## 人工确认凭据 / Manual confirmation

[官方说明](https://jlcpcb.com/help/article/how-to-check-and-confirm-parts-placement-before-assembly) 允许部分订单超时后自动确认。进入生产、DFM 页面、已匹配物料和待确认截图均不能证明用户亲自同意。旧文件缺 confirmation 时阻塞，禁止自动补填。逐项核对原始确认记录和最终图版，改版后重新确认。使用脱敏本地引用，不提交客户文件。

For ENGINEERING, provide the following top-level object only after checking explicit human approval. Use MANUAL and APPROVED only when documented. Match board, revision and image exactly. The script checks supplied metadata and cannot authenticate a receipt. Missing, automatic or pending approval blocks export.

```json
{"confirmation":{"mode":"UNKNOWN","status":"PENDING","source":"","board":"demo","revision":"A","image":"final.png"}}
```

## 文件核对 / File checks

从同一工作目录重跑 audit-smt.mjs，传 --rules。保留 inputs 和 hashes，包含 BOM、CPL、两份网表、几何、规则及可选库。evidence.hashes 以 image、confirmation.source、各位号 pcbView 和极性件 datasheet 的真实文件路径为键，以小写 SHA-256 为值。每个文件须在 1 B 到 128 MiB 之间。PowerShell 可用 `(Get-FileHash -LiteralPath 'final.png' -Algorithm SHA256).Hash.ToLowerInvariant()`。示例仅用于预览，不提供生产凭据。所有机贴件须有匹配的 mpn，手焊件单列。方向向量同象限仍相差超过 25° 时保留复核，这只是审查阈值。哈希能发现内容变化，不能认证来源。

Rerun audit-smt with --rules from the same working directory. Preserve inputs and hashes. Map each actual file path (image, confirmation.source, each pcbView and polarized datasheet) to its lowercase SHA-256 in evidence.hashes. Require matching MPNs. A difference above 25 degrees within a quadrant triggers review. This heuristic and file hashes cannot authenticate receipts. HAND tasks stay manual.

## 操作步骤 / Workflow

1. 在 rules.json 填写 board、revision、profile，对应板、装配版本和工艺库版本。运行 audit-smt.mjs 保存 JSON。每次改版重新采集。
2. 视觉 Agent 打开原图和板图，用板边与至少两个不对称特征校正视角和比例。以同一图左上角为原点，向右向下为正。pad 是焊盘组中心，part 是器件中心，pad1 和 pin1 是对应极性标记。无法配准则 registered=false。tolerancePx 按图像比例与定位误差确定。标记在轴附近或方向无法用象限表达时保留待核实。
3. 每个位号建立下列记录。非极性件填 polarized=false 并附 reason。依据原厂页核实 mark、feed、table。图像不能提供授权。缺人工确认时保持 false。
4. 确认后填写 reviewer、reviewedRevision、confirmed 和 orientationEvidence。全部检查通过才将已有独立校准的 sign 和 zeroDeg 写入新库。追加 --library old.json 继承旧记录，不覆盖已有文件。禁止从当前 CPL 倒推。重复不新增，冲突暂停。EVIDENCE_RECORDED 不能替代电气和生产审核。

Use matching board, revision and profile in rules and evidence. Supply registered pixel landmarks in one image frame. The script compares centers and marker quadrants, not raw image bytes. Review tape feed direction manually. C123 and DEMO are placeholders. Exit 0 means evidence recorded, 1 blocked, 2 invalid input or write failure.

```json
{
  "stage": "PREVIEW",
  "board": "JLCPCB-NE555",
  "profile": "public-demo",
  "revision": "before",
  "image": "rootImages/SMT Assembly JLCPCB orientation and position.png",
  "parts": {
    "U1": {
      "registered": true,
      "polarized": true,
      "tolerancePx": 6,
      "pad": [
        295,
        313
      ],
      "pad1": [
        265,
        354
      ],
      "part": [
        295,
        314
      ],
      "pin1": [
        316,
        343
      ],
      "datasheet": "TI xx555 Rev K PDF p24",
      "feed": "TI pocket diagram",
      "mark": "dot",
      "table": "NE555DR SOIC D 8 2500 330.0 12.4 6.4 5.2 2.1 8.0 12.0 Q1",
      "mpn": "NE555DR",
      "package": "SOIC",
      "pins": 8,
      "confirmed": false,
      "reviewer": "",
      "reviewedRevision": "",
      "orientationEvidence": "",
      "pcbView": "pcb.png",
      "lcsc": "C123",
      "footprint": "DEMO",
      "side": "T"
    }
  }
}
```

```bash
node lceda-pcb-review/scripts/review-placement.mjs --audit audit.json --evidence evidence.json --save next.json
```

