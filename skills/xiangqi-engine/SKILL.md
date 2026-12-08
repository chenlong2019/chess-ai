---
name: xiangqi-engine
description: 用本机 C++ 中国象棋引擎逐手对弈、复盘 FEN、ICCS PGN 或项目 JSON 棋谱，比较候选着，生成标有上一步及候选箭头的 PNG 棋盘图。
---

# 中国象棋对弈与复盘

用本技能目录下的 `scripts/xiangqi.mjs` 调用项目的 `chess-cpp`。在 PowerShell 中可将入口的绝对路径赋给 `$chessTool`，然后运行下列命令。引擎在本机执行，无需启动网页或 HTTP 服务。

## 下棋

- 用户执红先行时，等用户给出第一手。用户执黑时，运行 `node $chessTool play` 让引擎先走。若用户给出局面，尊重该局面的行棋方。
- 例如用户先走炮二平五，运行 `node $chessTool play --moves "炮二平五" --image`。展示引擎应着后的棋盘，然后等对方回复。下一轮使用上次输出的 `record` 路径，例如 `node $chessTool play --record $lastRecord --moves "马二进三" --image`。这样保留吃子、长将、长捉和重复局面所需的历史。
- 每次 `play` 只走一手引擎着法，并生成一份新的本机棋谱。旧文件仍可用于悔棋或试走另一条线。默认路径在系统临时目录；用户要求留存时，用 `--out` 指定一个新的 JSON 文件，可导入本项目。若返回终局，报出结果和原因，结束该局。
- 中文着法有歧义时，用 `legal` 核对并列出可选起点；让用户选定后再落子。也可直接用 ICCS，例如 `H2-E2`。ICCS 的 A0 在红方左下，内部四位数字坐标的第 0 行在黑方底线，优先向用户展示中文和 ICCS。

## 分析

从技能目录定位同一入口。以下命令只读棋局：

```powershell
node $chessTool analyze --record $pgn --line 0 --ply 30 --top 3 --time-ms 5000 --image
node $chessTool analyze --moves "炮二平五" --only "马8进7" --depth 6
node $chessTool legal --fen $fen
```

- `--ply 30` 指已经走了 30 个半回合，分析下一手。复核实战第 N 手时先看第 N−1 手后的局面，再用 `--only` 搜实际着法。项目 JSON 的主线为 0，变着从 1 开始。初始 FEN 通常缺少此前走法；判断重复或长将责任时优先使用带历史的棋谱。
- `analyze` 的首选来自 C++ 搜索。`--top` 在同一总预算内逐轮排除先前选项，候选可能达到不同深度。逐着对比可用相同的时间和深度上限分别跑 `--only`；引用各自实际完成的 `depth`。
- 向用户说明评分视角。`scoreRed` 正数偏红、负数偏黑，`scoreTurn` 则以落子前行棋方为正。没有完成深度时使用“尚无可靠评分”。程序直接返回的评分是搜索估计；如果要解释“下一手抓双”或“丢炮”，用 `--moves` 走入分支并再搜对手应着，核对实际吃子和将军。逐步再搜得到的是示例变化。

## 出图

候选含 `graph` 时，报告精确胜和负，`graph.distance` 是双方合计的半回合数，和棋为 null。此时 `depth: 0` 表示使用残局图。

对弈和候选分析默认在同一次调用加 `--image`，把 JSON 的 `image` 绝对路径作为 Markdown 图片嵌入回复，以便直接看到局面；用户要求纯文字时省略。图片来自本次走棋或搜索结果。分析图显示落子前的局面，编号对应返回的候选顺序；对弈图显示引擎应着后的局面。

- 只想看当前位置时用 `node $chessTool image --record $lastRecord`。给定 FEN、棋谱线路或手数的用法与 `show` 相同。没有上一步历史的 FEN 仅显示棋子位置。
- 默认红方在下，用户执黑或要求翻转时加 `--flipped`。需要保存到指定位置时，单独出图用 `image --out "局面.png"`；随走棋或分析出图用 `--image "局面.png"`。`play --out` 仍指棋谱 JSON。图片默认输出至系统临时目录。

运行 `node $chessTool --help` 可查看参数。需要支持原生 TypeScript 类型擦除的 Node.js（本项目使用 Node 24）。找不到引擎时，在棋类项目根目录运行 `npm run engine:build`，或者用 `CHESS_CPP_EXE` 指定已构建的可执行文件。项目内置的引擎位置为 `modules/xiangqi-engine/build/release`。
