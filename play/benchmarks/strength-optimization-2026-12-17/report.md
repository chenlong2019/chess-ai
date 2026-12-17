# C++ 引擎棋力回退定位与短预算根复核优化

2026-12-17 · Windows x64 · MinGW UCRT GCC · Release `-O3 -DNDEBUG` · 经典评估 · 单线程 · 每步 200 ms

**结论：优化版相对当前版本换色自对弈 61 胜 43 和 16 负，得分率 68.75%（配对 95% 区间 63.75%–73.75%），超过 60% 目标。**

追加验证（每步 10 秒、60 盘）：19 胜 20 和 21 负，得分率 48.33%（区间 40.83%–55.83%），与「长预算下两版等价」的设计预期一致 —— 无回归，也不产生增益。详见「10 秒/步长预算自对弈」章节。

## 根因

对弈配置沿用网页/iOS 服务的整组预设（`CHESS_CPP_STABLE_ROOT=1`：`rootVerification`、`forwardPruning`、`singularExtension`、`rootHeuristics` 全开）。在 200 ms 短预算下，根复核 `rootVerification` 会在主迭代加深换首选时另起一套独立置换表复搜原首选与新首选，触发条件是剩余时间大于 100 ms，预算窗口为整步 15%（上限 150 ms，强制威胁可到 600 ms）。200 ms 的整步预算里，这相当于把 15%–40% 的计算挪出主搜索，直接压低采用深度。

逐项关闭诊断（每批 24 个独立起点换色 = 48 盘，同批同预算；得分率从 b 方看）：

| 候选相对当前整组预设 | 胜 | 和 | 负 | 得分率 | 95% 区间 |
|---|---:|---:|---:|---:|---|
| 关 `rootVerification` | 22 | 20 | 5 | **68.09%** | 60.42%–76.09% |
| 关 `rootHeuristics` | 19 | 16 | 13 | 56.25% | 46.88%–64.58% |
| 关 `singularExtension` | 15 | 21 | 12 | 53.12% | 47.92%–58.33% |
| 关 `forwardPruning` | 13 | 20 | 15 | 47.92% | 39.58%–56.25% |
| 纯对照（两版相同） | 17 | 20 | 11 | 56.25% | 52.08%–60.42% |

另两组参照：整组预设相对全关预设为 11 胜 17 和 20 负（40.62%），方向一致；当前版本相对 12-11 历史构建 `de7a645` 为 78.12%（4 胜 13 和 31 负从历史版看），说明回退来自短预算时间分配，不是近期评估/残局表改动的回归。

## 优化实现

不是简单关掉复核，而是让复核预算与整步预算匹配：

- `src/xiangqi.hpp`：新增 `Options::explicitRootVerification` 与 `verificationMinBudgetMs = 1000`。
- `src/search.cpp`：`search()` 改为按值接收 `Options`，整步预算低于 1000 ms、非定深、非诊断、非 profile 且非显式指定时，自动关闭根复核；其余三项预设保留。iOS 原生调用同样受益。
- `cli/search.cpp`：`--root-verification 0|1` 视为显式指定，覆盖守卫；CLI 同步调整自身 `Options`，保证诊断报告的 `config.rootVerification` 与真实搜索一致；`serve` 单条请求走同一路径。
- `README.md`：补充「短预算守卫」说明。

显式 `--root-verification 1`、`--fixed-depth`、`--profile`、`--diagnostics` 与 ≥1000 ms 请求保持原有行为。1000 ms 起沿用已验证过的复核策略。

## 正式自对弈

| 项 | 设置 |
|---|---|
| 起点 | 项目冻结的 360 个实战起点池，按固定种子取 60 个（开/中/残各 20），换色 = 120 盘 |
| 双方 | `a` = 冻结当前版本 `build/release/baseline-current.exe`（SHA-256 `491cdf9a…`），`b` = 优化版 `build/candidate/chess-cpp.exe` |
| 预设 | 两进程均为 `CHESS_CPP_STABLE_ROOT=1`，无额外命令行开关 |
| 搜索 | depth 32、200 ms、单线程、冷启动，arena v3 规则，320 半回合上限 |
| 并发 | 8 盘同时，`scripts/learning/arena.mjs` |

结果 **61 胜 43 和 16 负，得分率 68.75%，胜局占比 50.83%**，无未决局。区间用 20,000 次按起点配对的百分位 bootstrap（`score.py`，种子 20261217）。纯对照同批噪声约 +6 个百分点，因此保守解读真实增益约 +10 至 +13 个百分点得分率，仍明显高于 60%。

复算：

```powershell
python play/benchmarks/strength-optimization-2026-12-17/score.py none-final off-rootver
$env:CHESS_CPP_STABLE_ROOT = '1'
node scripts/learning/arena.mjs --plan play/benchmarks/strength-optimization-2026-12-17/plans/none-final.json
```

## 验证门禁

- 候选与正式 Release 构建各跑 CTest：**19/19 全通过**（含 `search-diagnostics`、`search-modes`、`search-quality`、`search-strategy`、`serve-tt`、`engine-parity`）。
- `npm run typecheck`、`npm run lint` 通过。
- 1000 ms 对照：两版首选 `1927`、分数 42、采用深度 9 一致，节点数因限时波动不同（1,537,920 / 1,633,664），`config.rootVerification` 均为 true。
- 200 ms 自检：预设下 `config.rootVerification=false`，显式 `--root-verification 1` 为 true。

## 10 秒/步长预算自对弈（60 盘）

目的不是再次冲 60%，而是验证「短预算守卫」在长预算下不引入回归。守卫阈值 `verificationMinBudgetMs = 1000`，因此 10000 ms 请求**不触发守卫**，两版配置应当完全一致。开跑前实测双方（`--diagnostics lite`、10000 ms）：

| 版本 | `rootVerification` | 首选 | 深度 | 节点 | 耗时 |
|---|---|---|---:|---:|---:|
| `baseline-current.exe` | true | 1927 | 10 | 14,890,240 | 10005 ms |
| `chess-cpp.exe`（优化版） | true | 1927 | 10 | 14,882,689 | 10007 ms |

节点数差 0.05%，属限时搜索的正常负载波动。

| 项 | 设置 |
|---|---|
| 起点 | 同一 360 起点池，固定种子取 30 个（开/中/残各 10），换色 = 60 盘 |
| 双方 | `a` = `build/release/baseline-current.exe`，`b` = 正式输出 `build/release/chess-cpp.exe` |
| 预设 | 双方 `CHESS_CPP_STABLE_ROOT=1`，无额外开关 |
| 搜索 | depth 32、**10000 ms**、单线程、冷启动，arena v3，320 半回合上限 |
| 并发 | 12 盘同时 |

**结果：19 胜 20 和 21 负，得分率 48.33%，配对 95% 区间 [40.83%, 55.83%]，纯胜率 31.67%，无未决局。** 区间包含 50%，与「两版等价」的预期一致：长预算下优化既不产生增益，也不造成回归。

终局原因：将死 28、60 回合无吃子和棋 19、困毙 12、三次重复 1；平均 122.4 半回合/盘，共 7104 次引擎搜索，单次平均 9383 ms（强制着法不搜索）。30 个起点中 9 对换色结局相同、21 对不同，反映限时搜索在 12 并发下的负载噪声，而非版本差异。

因此**这轮不满足 >60% 目标，且按设计就不应满足**：优化的作用域是 <1000 ms 的短预算。若希望 10 秒级预算也获得增益，需要把 `verificationMinBudgetMs` 上调或把复核窗口改为按整步预算比例自适应，并重新做换色验证；本次未改动代码。

复算：

```powershell
python play/benchmarks/strength-optimization-2026-12-17/score.py none-10s
$env:CHESS_CPP_STABLE_ROOT = '1'
node scripts/learning/arena.mjs --plan play/benchmarks/strength-optimization-2026-12-17/plans/none-10s.json
```

可复现性说明：首轮在 49 盘时触发沙箱的批量删除保护（清除 checkpoint 累计 50 次），arena 中断；计划 `resume=true`，续跑一次即从 checkpoint 补齐剩余 11 盘，最终 60 盘齐全、无重复局。日志见 `games/none-10s/resume.log`。

## 棋局线索分析（60 盘 10s 复盘）

复盘对象：`games/none-10s/pair-*.json` 的 60 条 `learning.timeline`，共 5660 个不同局面、7104 次引擎搜索。

### 1. 最重要的坑：诊断模式会绕过短预算守卫

CLI 与 `search()` 的守卫条件都含 `!diagnostic`，因此 `--diagnostics lite` 下 200 ms 请求仍开启根复核。用同一批 40 个实战局面做两种口径对照：

| 口径 | 优化版 `verify=true` | 平均采用深度（优化/基线） | 首选一致率 |
|---|---:|---:|---:|
| `--diagnostics lite` | 40/40 | 9.05 / 9.03 | **97.5%** |
| 实战 `bestmove`（无诊断） | 0/40 | **9.22 / 8.95** | **72.5%** |

实战口径下 11/40 局面首选不同，深度差分布 `{0:30, +1:9, +2:1}`、`+0.275` 层；分歧样本中优化版多数深度更高。**后续任何棋力测量、自检、benchmark 都必须走实战 `bestmove` 路径**，用诊断数据会得出「两版等价」的错误结论。诊断模式只适合看 `research`/`iterations` 等内部结构。

### 2. 守卫阈值 1000 ms 是合理的（10s 下确无优化空间）

诊断抽样显示根复核成本随预算急剧下降：

| 预算 | 触发率（抽样口径） | 触发时复核节点占比 |
|---|---:|---:|
| 200 ms | 17/40 = 42.5% | 中位 **10.57%**，最大 17.4% |
| 10000 ms | 1~2/4 个关键局面 | **0.44%–1.6%**（12.5 万 / 2815 万；33 万 / 2042 万；7.5 万 / 1319 万） |

10s 下 `rootVerificationAttempts` 通常为 0 或 1，复核节点只占千分之几，不会挤占迭代加深。这解释了 10s 验证的 48.33%，也说明想让 10 秒级预算再提升，靠调复核阈值收益极低。

### 3. 残局「优势转化」是最明显的引擎短板（可操作）

19/60 盘（31.7%）以「60 回合无吃子」判和，其中末段 20 步评估峰值可达 ±835~958 厘兵（约 8–9.6 兵），却始终无法制造吃子或将死：

- `pair-00018-red-a` 末段峰值 -958；`pair-00006-red-b` +845；`pair-00001-red-b` -835。
- 末段 20 步中平均约 11 步 `score=0`，深度 23–29，每步 10s 用满（如 `pair-00018-red-a` ply 185–190 连续 6 步 0 分、2200–2800 万节点），没有原地来回走子（0 次），但同一子反复移动 2–11 次。
- 剥离规则历史后对末段局面单独诊断给 `+912 / depth 13`，而实战该步只有 `depth 1 / 24 nodes / 4 ms`（唯一合法着法）。注意诊断未传历史时 `config.quietPlies=0`，这不代表实战无感知。

**口径修正（重要）**：实战中 `scripts/cpp-rule-history.mjs` 会传 `--quiet-plies N --reversible ...`，引擎**搜索层已有完整的 60 回合规则感知** —— `visit()` 用 `quietPliesAt[ply]==nonCaptureLimit` 判和、`searchRuleKey()` 把 quiet 纳入 TT key、`repetitionBans` / `adjudicateRepetition` 处理长将、`endgame.cpp` 有 `EndgameSolver` 残局表。真正缺的是**静态评估层**：`Search::evaluate()` 只接收 `pos`，不接收 `quietPliesAt[ply]`，也就是「距 60 回合还剩多少步」不会转成「该主动制造吃子」的分数激励。上一版把这点表述为「引擎没有进度感知」不准确，此处更正。

- **表基覆盖缺口**：`tablebase.hpp` 的 `maxTablePieces=8`，而 19 盘判和末段子力中位数 9 子，仅 **7/19 ≤8 子**（分布：5 子×2、6×1、7×1、8×3、9×6、10×3、16×3）。`searchWithRootGraph` 给 `EndgameSolver::solve` 分配整步预算的 **70%**（10s 下 7s），9 子以上局面无法用表基证明结论。

**建议**：在根层策略或静态评估中加入「无吃子进度」激励，使优势方在接近判和时主动制造吃子/兑子、劣势方主动拖和；这是比再调复核窗口或扩表基更可能带来长预算增益、且改动面更小的方向。

### 4. 其他线索

- **困毙 12/60（20%）**，加上 19 盘 60 无吃子和棋，残局收官类终局合计 51.7%。将死/困毙局最后 4–6 步均为 ±99899x 杀棋分且随 ply 递增，说明困毙已被纳入杀棋搜索，非规则 bug。
- **一处潜在连杀盲区**：`pair-00011-red-b` ply 68 黑方自评 -284（depth 13），两步后即被连杀；对该局面重跑 10s 诊断得 -189 / depth 17 / seldepth 25，首选仍是 `1628`，PV 为 `1628 3837 2816 3738 1628`（含重复着法、无杀棋分）。可作为「将军延伸 / 连杀检测」的专项题面。
- **红方先手优势明显**：1-0 27 盘、0-1 13 盘、和 20 盘（红胜率 45%，黑 21.7%），换色配对必要。按棋谱来源分组的 b 方得分 36.11%（各地杯賽）~54.55%（全國賽對局譜），在等价对照下应视为**噪声基线**，未来实验需按来源分层平衡。
- **噪声量级**：1632 个复用局面中 91.2% 着法一致；由双方都走过的 1491 个局面一致率 97.1%。143 个分歧局面的评估分差中位仅 **13 厘兵**、深度差中位 1 层，但 30 对起点中 21 对换色结局不同 —— 微小着法分歧被 120+ 半回合放大。60 盘的区间宽达 ±7.5 个百分点，检测 5 个百分点以内的真实增益需数百盘或增加起点数。
- **时间管理健康**：6954 次正常搜索的 ms 分位 p10/p50/p90 = 10003/10004/10004，`ms>10500` 为 0，12 并发未造成超时或负载失衡，48.33% 不是负载异常产物。

## 可确定的提升清单与残局起步方案

按证据强度分级，区分「已验证」「确定存在」与「仅为线索」：

| 级别 | 项 | 证据 | 动作 |
|---|---|---|---|
| 已落地 | 200 ms 短预算守卫 | 61W43D16L / 68.75% | 已完成；10s 复核仅占 0.44%–1.6% 节点，**上调阈值无收益** |
| 确定·零成本 | 测量口径改实战 `bestmove` | 40 局面一致率 97.5%(诊断) vs 72.5%(实战)、平均深度 9.22/8.95 | 固化到验证脚本/CI，避免误判「两版等价」 |
| 确定·残局短板 | 静态评估层无 `quietPlies` 进度激励 | `Search::evaluate()` 只接收 `pos`；19/60 判和、末段 ±835~958 厘兵、约 11/20 步 score=0 | 最小可改点 |
| 确定·覆盖缺口 | 表基 `maxTablePieces=8` | 19 盘判和末段仅 7/19 ≤8 子；表基占整步预算 70% | 12/19 帮不上 |
| 仅线索 | 连杀盲区 1 例、困毙 20%、棋谱分组差、红方先手优势 | 单样本 / 等价对照噪声 | 不作为确定提升 |

**残局起步的最小正确方案**：只改根层 —— 当 `quietPlies >= T`（建议 40）时对「能制造吃子」的着法加权、纯静默着法降权，加可开关（`--progress-bias`）；不动评估函数、不动搜索主线、不重训权重，约 1–2 个文件、几十行 + 单测，CTest 19 项回归，可回退。

**验证口径**：先从 19 盘判和末段构造残局题集（带完整 `--quiet-plies/--reversible`），测「剩余无吃子步数内能否制造吃子/将死」；60 盘换色赛区间 ±7.5 个百分点，对这种改动太钝，题集通过后再上换色赛。

更大但风险高的备选：评估层加进度项（影响所有局面，需重训/全量回归，中～大）；表基扩到 9–10 子（状态空间爆炸，大）。

## 残局题集基线与「是否需要 NNUE 训练」的判断

用现成题集跑基线（`npm run endgame:test -- --engine cpp --suite verified --count 718 --seed 1 --time-ms 200`，该脚本禁用开局谱、云库、本地谱着、精确表、教师排序、C++ 根残局图与兑换求解，只测引擎搜索+评估）：

| 指标 | 结果 |
|---|---:|
| 胜和保持 | **701/718 = 97.63%** |
| 保胜 | 579/590 = 98.14% |
| 守和 | 122/128 = 95.31% |
| 原谱吻合 | 520/718 = 72.4% |
| 平均深度 / 用时 / 总节点 | 10.59 / 133 ms / 2.12 亿 |

17 道丢分题**全部是 5 子题**（5 子题 549 道中 3.1% 丢分；4 子 164 道、3 子 5 道均 0 丢分），`score` 在 200–550、深度 9–14，形态是「自认优势却把胜走成和 / 把和走成负」。报告：`endgame-baseline-718.json`（20 题小样本 `endgame-baseline-20.json`）。

**结论：残局提升不需要做 NNUE 评估训练，已有实验证据指向相反方向。**

- `docs/xiangqi-nnue.md` 五轮实验：v4 静态误差按阶段为开局 43.95 / 中局 142.92 / **残局 163.83 cp**（残局最差）；v4 对手工评估选着 -9.21 cp（区间 [-18.68, -0.53]）；v5 两个候选盲测区间都跨零，**继续以手工评估作为默认**。
- `scripts/learning/nnue_teacher.py` 的 `QUIET_CUTOFF = 50` 明确排除「连续至少 50 个半回合未吃子」的局面，正是本项目 60 回合判和短板的区域 —— 现有 NNUE 数据管线结构上覆盖不到。
- `play/learning/endgame-quiet-lmr/findings.md`：v3(NNUE) 在第 6 对第 102 回合残局题上，12 层 / 340 万节点、乃至关闭 LMR 的 6339 万节点都走入教师判 −M12 的 `3070`，自评 −66；**手工评估**同配置选 `2907` 可守。v5 也在飞将牵制题第 12 层误走并 24 半回合后困毙。

因此 718 题余量只有 17 题（2.4%），是最直接的评估层验收集；而 19/60 的 60 回合判和短板发生在 9–16 子局面，属规则/进度/根层策略问题，换评估器不解决。优先级：根层 `quietPlies` 激励（小）> 用 `texel.py` 调手工评估特征（中，且必须过 17 题验收集）> NNUE 重训（大，需重做标注管线，历史成功率 0/5）。

## 案例诊断：单马双仕双相对单炮的 652 分虚假优势（9–16 子优势转化方案）

用户给出实战截图：红马 1、仕 2、相 2、帅，黑炮 1、将；红马吃不到黑炮，棋理为正和，但 App 报「红优 652 分」。

**局面**（引擎 99 字符编码，红在下）：`000c00000/000000000/000002000/000000000/000000000/000000000/0000000d0/000430003/000000000/000450000`，红先。

| 口径 | 结果 |
|---|---|
| `eval BOARD red --search-score` | **657** |
| 实战 `search ... 200 1`（`CHESS_CPP_STABLE_ROOT=1`） | `bestmove 8769 score 652 depth 10`，与截图完全一致 |
| 实战 `search ... 10000 1` | `score 668 depth 13`（2000 万节点，仍不降） |

### 根因：不是搜索深度，是评估层缺「不可取胜材料 + 倒计时」

1. **657 几乎全是子力差**。`squareValue` 给红马 ≈425、双仕 ≈150×2、双相 ≈200×2（合计 ≈1125），黑炮 ≈470，净 ≈655；`score.hpp` 的 `24*guards` 只回补 96。评估没有任何「单马不能将死」「单炮无架子难胜」的知识。
2. **已有的堡垒缩放被 `phase` 门槛绕过**。`score.hpp` 有 `if(phase==1 && pos.attackingPieces<=2)` 分支，对「单炮进攻方 vs ≥2 防守子」把 `total/=4`；本局 `phase = attackingPieces + rooks - pawns = 2`（红马+黑炮），**恰好不满足**。且该分支只除 4 而非归零，方向也是「炮方难胜」而非「马方难胜」。
3. **搜索层其实完全知道是和棋**。`visit()` 在 `quietPliesAt[ply]==60` 返回 0，`searchRuleKey` 含 quiet。倒计时扫描（200ms 实战口径）：

| `--quiet-plies` | 0 | 20 | 40 | 50 | 55 | 58 | 59 |
|---|---:|---:|---:|---:|---:|---:|---:|
| score | 652 | 652 | 652 | 396 | **0** | **0** | **0** |
| depth | 10 | 10 | 10 | 10 | 16 | 16 | 1 |

10s 下 quiet=55 也给 0（depth 22）。**虚假优势窗口约 45–50 个半回合**：引擎白烧时间追一个不存在的胜利，直到临近判和才归零。`Search::evaluate()` 只接收 `pos`，不接收 `quietPliesAt[ply]`，正是缺口所在。
4. **表基/求解器结构上覆盖不到**：`EndgameSolver` 图求解仅 ≤5 子，`searchWithRootGraph` 接入条件更是 `count()<=4`；`ExchangeProbe` 要求恰好 5 子；`tablebase.hpp` 的 6–8 子只支持「一马+本方防守子 vs 光将或一仕」。本局 8 子但黑方是炮，全部落空。

### 推广到 19 盘判和末段：方案覆盖面

对 19 盘「60 无吃子」判和的末段局面跑 `eval --search-score` 并统计子力组合（完整表见分析脚本输出）：

| 类别 | 数量 | 说明 |
|---|---:|---|
| 至少一方无车/炮/兵（无强取胜子力） | **4/19** | 用户案例同类；`+777` 单马 vs 双仕、`+326` 单马 vs 双相双仕、`+142` 单马单仕 vs 单炮 |
| 优势方仍有车/炮/兵却转化失败 | **15/19** | 如 `pair-00018-red-a`：黑有炮+兵+双仕双相、eval **−1000** 仍判和（即此前报告的末段峰值 −958） |
| `\|eval\| >= 300` | 9/19 | 末段分数中位 237 |
| 子力数 | 5–16，中位 9 | 表基 ≤8 子只覆盖 7/19 |

**结论修正**：上一节推荐的「根层给吃子着法加权」对本案例**无效甚至有害**——红马根本吃不到黑炮，激励只会让它徒劳追逐不存在的吃子。需要按类别分层。

### 方案分层（按确定性 × 工作量）

| 方案 | 改哪里 | 覆盖 | 工作量/风险 |
|---|---|---|---|
| **A. 不可取胜材料判定/优势钳制**（推荐先做） | `score.hpp` 加材料配置判定：一方无车/炮/兵且另一方防守子足够时，把优势分钳到 ≤50（不硬判和）；约 30–50 行 + `Options` 开关 | 4/19 判和末段 + 用户案例；消除 652 类虚高 | **小 / 低**，可回退；须防误伤「马+兵」「马+炮」可胜组合 |
| **B. 倒计时折扣**（通用、覆盖 9–16 子） | `search.cpp` 的 `evaluate()/quietEval()` 传入 `quietPliesAt[ply]`，按剩余 `R=60−q` 与取胜所需步数 `R0` 折减非杀棋优势：`f=min(1,R/R0)` | 19/19；把 quiet=55 的「0」平滑前移，逼优势方主动制造吃子 | **中 / 中**，影响所有限时搜索；TT `ruleKey` 已含 quiet，无冲突 |
| **C. 根层吃子激励**（原推荐，降级为 B 的补充） | 根层按 `quietPlies>=40` 给能制造吃子的着法加权 | 仅 15/19 且确实存在可制造吃子的局面 | 小；对 A 类无效 |
| **D. 扩表基/求解器布局** | `tablebase.hpp` 布局类别、`EndgameSolver` 上限 | 本例 8 子可覆盖 | **大**，状态空间爆炸，不优先 |
| **NNUE 重训** | — | — | 不解决：`QUIET_CUTOFF=50` 排除目标区域，残局静态误差最大，历史 0/5 |

**推荐顺序**：A（确定、小、可回退）→ 用本局 `eval` 657→≈0 + 718 题（不得跌破 701/718）+ 19 盘末段题集验收 → B（加开关，全量 CTest 19 项 + 718 题 + 60 盘换色赛）→ C 作为 B 的补充；D 不做。所有棋力测量走实战 `bestmove` 路径，不碰 `--diagnostics`。

## 方案修正：从「材料特例表」到通用的规则感知评估

用户质疑「那么多局面全部用特例来区分吗」—— 成立。方案 A（枚举不可取胜材料组合）只是最快见效的补丁，不是好架构：

| 问题 | 量化/说明 |
|---|---|
| 覆盖窄 | 19 盘判和末段只有 **4/19** 属无车/炮/兵的不可取胜材料，其余 15/19 优势方仍有取胜子力 |
| 组合爆炸 | 车/马/炮/兵 × 仕/相数量 × 双方组合，且需区分「马+兵」「马+炮」等可胜组合，规则表会持续膨胀 |
| 易误伤 | 硬钳到 0 会让引擎放弃本可取胜的局面；钳到 50 的阈值仍是拍脑袋 |
| 不可维护 | 每发现一个反例加一条规则，与 `score.hpp` 已有的 `phase==1` 缩放（本例恰好绕过）同类病根 |

### 核心思路转换

不要问「**哪些局面是和棋**」（无穷的离散表），改问「**这个优势在剩余规则时限内兑现的概率有多大**」（所有局面共用的连续量）。静态分 `score` 是「局面有多好」的启发式，但棋力取决于「规则下能拿到什么结果」。把评估锚到后者：

```
effective = score × (1 − P_draw(R, ...))      R = 60 − quietPliesAt[ply]
```

`R=0` 时 `P_draw=1`，与 `visit()` 返回 0 的边界连续；等价于**把深度 60 的规则边界软化成连续先验**，用搜索层的已知规则校准评估层，而不是用材料表去猜。

**为什么在本项目里这是「好一点」而不是推倒重来**：
- `quietPliesAt[ply]` 已在搜索树逐层传播（1203/1278/1611 行等），TT 的 `searchRuleKey` 已含 quiet → 折扣是「位置的函数」，不破坏置换表一致性；只需让 `Search::evaluate()/quietEval()` 接收 `R`。
- 项目已有**同一种设计范式**：`EvalPhase::classicalPhase(pos, material, pawns, guards)` 用连续量插值出 opening/endgame 权重，`adjustment()` 做线性混合，而非材料特例表。加一个 `R` 维度是同一思路的延伸。
- 三态 WDL 的锚也已存在：`scripts/learning/texel.py` 的 `LOGISTIC_K=ln10/400` 就是 cp→胜率映射，标签是 adjudicated 终局结果（`1-0`/`1/2-1/2`/`0-1`），且已有 train/validation 按 group 分层、正则与 `features` CLI（`base` + 10 特征）的完整管线。

### 参数由数据标定，不手工设阈值

1. `features` CLI 增一列 `quiet`（1 处，约 5 行），`texel.py` 的 `FEATURES` 相应扩展；把 `g(R)` 的 1–3 个参数（或三态 logistic 的 draw 分支）纳入 `_fit()` 拟合。
2. **标注数据现成**：`games/none-10s/` 的 60 盘 `learning` 记录正是 `_games()` 的输入格式（含 19 盘判和 + 其它和棋），加上 `play/` 下历史自对弈档案；无需新造棋谱或外部标注。
3. 用 `endgame-baseline-718.json` 的 718 题作验收集（胜和保持不得低于 701/718），再用 19 盘末段题集与 60 盘换色赛把关。

同一连续函数自动覆盖三类情形，无需任何材料特例：不可取胜材料（数据学到 `P_draw≈1`，本例 657→≈0）、9–16 子转化失败（`R` 减小时 `P_draw` 上升，逼优势方尽早制造吃子）、可胜局面（`P_draw≈0`，不误伤）。方案 B 因此取代 A 成为主线；A 只作为「数据不足时的过渡补丁」保留。

### 更彻底但成本更高的备选（无需任何参数）

把根层改成「**规则时限内的证明搜索**」：`R` 较小时对根着法做一次只考虑吃子/将军/逼迫的专用搜索，验证能否在 `R` 步内制造吃子，不能则把分数钳 0。用搜索代替评估猜测，是现有 `EndgameSolver`/`ExchangeProbe` 的通用化（把「≤5 子图求解」换成「倒计时内的吃子可达性」）。计算成本高，作为后续方向，不作为第一步。

**主要风险**：折扣过强会误伤需要 40+ 步才能取胜的真实优势局面；这正是要用 718 题与换色赛把关的原因。所有棋力测量走实战 `bestmove` 路径。

## Pikafish 源码对照结论（只读分析，未改代码）

源码 `D:/games/Pikafish`（`f1b2208b`，Stockfish 派生 UCI 中国象棋引擎，106 个源文件）。

### 有帮助，但不是「抄残局特例」

1. **验证了方案 B 的方向**：`src/evaluate.cpp:38-50` 的 `scale_evaluation()` 用**连续线性折扣**处理无进度倒计时：
   ```cpp
   v += i64(material) * v / 80030;      // 材料缩放
   v -= v * pos.rule60_count() / 244;   // Damp down the evaluation linearly when shuffling
   ```
   `rule60 ∈ [0,119]`，`rule_judge` 在 `>=120` 硬判和；`244 ≈ 2×120+4`，折扣因子 `1−r/244`（r=0→1.0、60→0.754、119→0.512）。**边界不归零**，硬判和交给规则层；折扣是 NNUE 输出的后处理，与评估器无关，可同样加在本项目 `Search::evaluate()` 上。
2. **没有 `endgame.cpp` / `material.cpp`** —— 现代 Pikafish 已删除 Stockfish 旧版的 Endgame 特例注册表。唯一的材料判定是 `position.cpp:1334-1400` `rule_judge` 的 insufficient material（无兵时按 `major_material`=车/马/炮价值分级，仅覆盖「无大子」「单炮且无仕」「双炮且无仕」等）。**本例不满足**：红马 720 + 黑炮 773 = 1493 ≠ 单炮 773 → 返回 `NO_DRAW`。即强引擎也不认为「单马 vs 单炮」该由规则表判和，靠的是 NNUE 内化的残局知识。**这直接坐实「不要堆材料特例表」（方案 A 降级）**。
3. **三个本项目缺的配套机制**（`rule60` 相关用法集中在 9 处）：

| 机制 | Pikafish | 本项目 |
|---|---|---|
| TT key 按倒计时分桶 | `position.h:295` `adjust_key60`：`/8` 分档、14 步起区分 | `searchRuleKey` 逐 quiet 精确，**更细，无需改** |
| TT 杀棋分按剩余步数降级 | `search.cpp:1843` `value_from_tt`：`VALUE_MATE - v > 120 - r60c` 时降级为最高非杀棋分 | TT 读取只做 `v-=ply`/`v+=ply` 的 mate ply 修正，**缺此机制** |
| 临近判和禁用 TT cutoff | `search.cpp:862` `if (rule60_count() < 116)` | 无对应 |
| 来回走子检测 | `search.cpp:145` `is_shuffling` | 有 `avoidCheckLoops`/`previousCheck`，思路类似 |

`value_from_tt` 最有价值：阻止「剩余步数内根本来不及将死」的杀棋分被 TT 复用，与本例 652 分虚假优势同源（规则时限 vs 分数脱节），约十几行。

### 不能借鉴 / 需换算

- 仓库**不含 `.nnue` 网络文件**（README 要求另行下载），且本项目 `docs/xiangqi-nnue.md` 五轮实验 0/5、残局静态误差最大、教师 `QUIET_CUTOFF=50` 排除目标区域 → 不重走 NNUE 路线。
- 阈值不同：Pikafish 120 半回合、本项目 `nonCaptureLimit=60` 半回合；照搬分母应按比例换成 ≈122（`v -= v*q/122`）。
- 子力单位不同（车 1305/马 720/炮 773/仕 219/相 187/兵 144 vs 本项目 900/400/450/150/200/100），常数不可直接抄。
- **线性阻尼不能单独修本例**：按 `1−q/122` 套 657 → q=0 仍 657、q=40 约 442、q=55 约 361，直到 `visit()` 在 q=60 硬归零。根子是手工评估认为红优 657，Pikafish 用 NNUE 内化知识解决，本项目仍需评估层 `P_draw` 校准（texel 标定）或搜索层自校准。

### 建议优先级（仅结论，未实施）

1. 抄机制不抄网络：`value_from_tt` 杀棋分降级 + `1−q/122` 线性阻尼（参数有强引擎依据，再用 `texel.py` 标定分母）。
2. `r60<116` 类 TT 保护优先级低（本项目 ruleKey 已逐 quiet 精确）。
3. 不做：材料特例表、insufficient material 分级照搬、NNUE 重训。
4. 验证：718 题 ≥701/718、本例 657 随 q 的折扣曲线、19 盘末段题集、60 盘换色赛，一律实战 `bestmove` 口径。

## Pikafish 本地构建与外部裁判对照（实际跑通）

**结论：能跑，已编译并完整跑通。** `D:/games/Pikafish`（`dev-20261214-f1b2208b`）：

```bash
cd /d/games/Pikafish/src
/d/software/mingw64-ucrt/bin/mingw32-make -j4 build ARCH=x86-64-avxvnni COMP=mingw
# 产物 src/pikafish.exe（3.9 MB）；GCC 13.2.0 交叉编译器，C++17 + LTO + 静态链接
```

两个必须踩过的坑：

1. `make build` 依赖 `net` 目标执行 `scripts/net.sh`，会去 GitHub 下载 `pikafish.nnue`；默认代理 `127.0.0.1:54999` 仅 186 KB/s（50 MB 需十余分钟，25 s 即超时失败）。本机 Clash 的 `127.0.0.1:7897` 为 **1.7 MB/s**，用 `curl --proxy http://127.0.0.1:7897 -L` 约 30 s 下载完，50,308,806 字节，sha256 `071aefc0730e…`。也可把已存在的同名文件放进 `src/` 跳过下载。
2. 本机 `/d/software/Pikafish/pikafish.nnue`（9 月版，50,706,378 字节）**与源码不兼容**：`uci/isready` 能过，但一执行 `eval`/`go` 即报 `Network evaluation parameters compatible with the engine must be available` 并终止（`network.cpp:264` 校验 header hash != `Network::hash`，架构已变）。必须用官方 master-net。

运行验证：`uci`→`uciok`、`isready`→`readyok`、`NNUE evaluation using pikafish.nnue (61MiB, (62083, 1024, 32, 32, 1))`；`bench 16 1 10 default depth` = 602,612 节点 / 500 ms = **1,205,224 nps**。注意用管道喂命令时 `go` 是异步的，末尾 `quit` 会被提前读到导致 `nodes 0` 假象，需 `sleep` 后再发 `quit`，或直接用同步的 `bench`。

### 关键对照：同一残局，Pikafish 判 0 分

把本项目局面编码转 UCCI FEN（`3k5/9/5N3/9/9/9/7c1/3AB3B/9/3AK4 w - - 0 1`，`d` 命令打印棋盘已核对一致）后：

| | 本项目 | Pikafish |
|---|---:|---:|
| `eval` 静态评估 | **+657 cp**（实战 200 ms `score 652`） | `NNUE evaluation +3`（内部单位）、`Final evaluation +0.01`（白视角） |
| 5 s 搜索 | 10 s 仍 668 cp / depth 13 | `score cp 0` 恒定到 **depth 70**、908 万节点、1.8M nps，PV 全是循环走子（`e2c0 h3c3 f7d6 c3c9 …`），明确判和 |

`scale_evaluation` 中 `rule60=0`，折扣不生效 —— **0 分来自 NNUE 本身**，印证上一节「强引擎不靠材料特例表，靠评估器内化残局知识」。

### 19 盘判和末段的外部裁判对照

把 19 盘「60 回合无吃子」末段全部转 FEN 让 Pikafish 各跑一次 `eval`（单进程），并与本项目 `eval --search-score` 对照：

| 指标 | 本项目 | Pikafish |
|---|---:|---:|
| `\|score\|` 中位 | **237 cp** | **1.0 cp** |
| `\|score\| ≥ 300` | **9/19** | **0/19** |
| 最大偏离 | −1000（`pair-00018-red-a`） | −250（同一局） |

即本项目的「虚高优势」不是个别反例，而是这批判和末段的系统性偏差；Pikafish 几乎全识别为和棋。

**对方案的影响**：上一节「NNUE 不解决」需精确化 —— 不成立的是「本项目自研 NNUE 五轮实验 0/5、`QUIET_CUTOFF=50` 排除目标区」这条路；Pikafish 的成熟网络（62,083 输入特征 / 1024 隐层 / 32 layer stacks，海量自对弈数据）确实内化了这类知识。但复刻其训练成本极高，更现实的用法是**把跑通的 Pikafish 当作外部裁判/标注源**：给 `texel.py` 提供残局标签、或校准方案 B 的 `P_draw(R)`，比再调材料表或重训 NNUE 都更省。使用时注意三处口径差异：UCCI FEN vs 本项目十六进制局面编码、子力单位（车1305/马720/炮773 vs 900/400/450）、规则阈值（120 vs 60 半回合）。

## Pikafish 作为 iOS 可选引擎的集成分析（未改代码）

**结论：可以做成引擎切换的第 4 个选项，但不能以「外部可执行文件」形态进 App。**

### 现有切换机制（改动入口已明确）

| 位置 | 现状 |
|---|---|
| `src/xiangqi/gameEngine.ts` | `EngineChoice = 'auto'\|'cpp'\|'js'`；`engineLabels`、`engineSettings()` 白名单 `read()`、`gameEngine()`、`searchGameMove(choice, input, signal, cpp, js)` |
| `App.tsx:615` `EngineChoices` | 渲染 `(['auto','cpp','js'] as const)` 单选；`forcedCpp`/`usesCpp` 不可用提示；`engineMatchLabel` |
| `src/xiangqi/useGame.ts:563` | `searchGameMove(engine, input, …, usesCpp ? requestCpp : null, js)`；`ponder` 条件 `engine !== 'js' && usesCpp`；错误名 `engine === 'cpp' ? 'C++' : 'JS'` |
| `src/xiangqi/analysisClient.ts` | iOS 侧 `requireOptionalNativeModule('XiangqiEngine')`，契约 `begin/cancel/search`；输入 `board` 十六进制 10×9、`black`、`banned`/`history`/`reversible`/`quietPlies`，输出 `move`(4 位数字)、`score`、`depth`、`nodes`、`threads` |
| `modules/xiangqi-engine/ios` | Expo 原生模块：`XiangqiEngine.podspec`（静态 framework、C++17、`src/*.{hpp,cpp}`）、`XiangqiEngineModule.swift`、`XQEngineBridge.mm` |
| `scripts/serve-chess-cpp.mjs` + `analysisClient.web.ts` | **已存在 HTTP 引擎服务范式**：`/health` 返回 `engine:'chess-cpp'`，`EXPO_PUBLIC_CHESS_CPP_URL`/`PORT`，`searchService()`、`timedServiceSearch()`；`app.json` 已开 `NSAllowsLocalNetworking` |

`searchGameMove` 对 `choice !== 'auto'` 会 `book:false` 并 `delete input.endgameHint/tablebase`，且 `legalSearchMove` 做走法合法性校验 —— 外部引擎天然走「无库独立搜索」并有安全网。

### 内嵌路线的三道硬约束

1. **iOS 沙盒禁止 `fork`/`exec`/`posix_spawn` 启动 bundle 内可执行文件**（App Store 明确拒绝，Apple DTS 论坛与 Stack Overflow 一致）。Pikafish 是 UCI 进程：`main.cpp` → `UCIEngine::loop()` 内 `getline(std::cin, cmd)`（`uci.cpp:101`）。必须交叉编译成静态库并把 UCI 循环改造成函数式 API / 重定向 cin/cout，不能照搬 exe。
2. **编译与资源**：Makefile 无 iOS target（`apple-silicon` 是 macOS arm64、`armv8-dotprod`/`arm64-universal` 是通用 ARM），需自配 `-isysroot iphoneos -arch arm64`。好消息是上游已有 `__APPLE__` 适配：`shm.h` 启用 `USE_UNIX_SHM` 并含 `<mach-o/dyld.h>`/`_NSGetExecutablePath`，`shm_unix.h` 有 `#if !defined(__APPLE__)` 分支，`numa.h` 的 `sched_getaffinity` 受 `#if defined(__linux__) && !defined(__ANDROID__)` 保护，`external/` 自带 zstd 解压源码。但 `SystemWideSharedConstant` 在 iOS 上的 `shm_open`/`mmap` 需实测，且有 `LocalMemory` fallback。`pikafish.nnue` 50,308,806 字节、解压 61 MiB，直接进包体。
3. **GPLv3 合规**：静态链接会使整个 App 成为 GPL 覆盖作品，而 FSF 认为 App Store 条款违反 GPLv3 第 6/12 条（VLC 2011 下架先例），业界通常以「App Store Exception」或服务端隔离规避。现有 podspec 声明 MIT。上架前必须法务确认。

### 协议/语义差异（两条路线都要处理）

- UCCI FEN（`3k5/9/… w - - 0 1`、列 a–i、行 0–9）vs 本项目 10×9 十六进制 board；`position`+`go movetime` vs 单次 `search`；`bestmove e2c0` 需换算成 `[0-8]\d[0-8]\d`。
- **规则阈值 120 半回合 vs 本项目 `NON_CAPTURE_LIMIT=60`**；`quietPlies`/`reversible`/`banned`/三次重复历史无 UCI 对应字段，需在适配层用 FEN 半回合钟 + 走法过滤传递，否则 60 步判和临近时可能给出违规建议。
- 评估分单位不同（Pikafish `cp` 经 `to_cp` 缩放，本项目自有 score）、`depth` 不可比；线程/Hash 需限制（默认 1 线程 / 16 MB，手机建议 2–4 线程）。

### 三条路径

| 路径 | 做法 | 工作量 | 风险 |
|---|---|---|---|
| **A. 服务化（推荐，真正「外部引擎」）** | 新 `scripts/serve-pikafish.mjs`：UCI 子进程 + `/health`+`/search`，复用 `serve-chess-cpp.mjs` 接口形状；iOS 端复用 `analysisClient.web.ts` 的 `searchService` 模式加 `requestPikafish`；`EngineChoice` 加 `'pikafish'` | **小～中** | 无 GPL 传染（不分发引擎）、无 50 MB 包体、无交叉编译；依赖局域网/服务器在线 |
| B. 内嵌静态库 | 交叉编译 + 改 UCI 循环 + 新 Expo 模块 + bundle nnue + 转换层 | **大** | GPLv3 上架、包体、shm/发热 |
| C. 仅开发期外部裁判 | 已跑通的 Windows 版给 `texel.py`/题集打标签，不进 App | 极小 | 无 |

**A 的具体改动点**：`gameEngine.ts`（类型/标签/白名单/分发）、`App.tsx`（选项数组、不可用提示）、`analysisClient.ts`（新客户端）、`useGame.ts`（按 engine 选函数、错误名、ponder 条件）、新服务脚本。建议先只做 A 的服务端 + 一个 CLI 自测，再接 UI。

## 已知限制

- 68.75% 的增益结论适用于 200 ms 级短预算的经典评估单线程对弈；10000 ms 已完成 60 盘换色验证，结论为「无回归、无增益」（48.33%）。
- 棋局线索基于 60 盘 10s 对局与 40 个局面的 200 ms 双版对照，属观察性结论；「优势转化短板」「连杀盲区」尚未做专项验证或修复。
- 和棋率较高（43/120 = 35.8%），得分率与「胜局占比」不是同一指标；本报告按胜负和的 1/0.5/0 得分率判定「胜率」。
- 限时搜索受机器负载影响，重跑结果会有波动；区间未做多重比较校正。
- 冻结的当前版本 exe 保留在 `build/release/baseline-current.exe`，优化版已合入 `npm run engine:build` 的正式输出。

## 决策落地：B2 离线内嵌（2026-12-17）

用户最终选择：**不用在线的、全部离线；Pikafish 仅内部使用（不上架）**。因此路径 A 服务化与 ODR 联网下载均排除，采用「内嵌静态库 + NNUE 走 iOS 文件共享」的 B2 变体。上面「三条路径」中 A 的推荐是上架语境下的结论，此处按新约束修正。

**约束变化**：`Copying.txt:164` 明确「不 convey 即可无条件制作、运行与传播」，内部使用不构成 GPLv3 分发 → 无需开源整个 App、无需 App Store Exception；200 MB 蜂窝上限/审核同样不适用。新暴露的硬阻塞是本机无 Xcode（`which xcodebuild xcrun clang++` 全空，仅 MinGW GCC 13.2），`arm64-apple-ios` 静态库与真机 nps 需 EAS Build / Mac 验证。

**落地内容**：`modules/xiangqi-engine/pikafish/`（100 个文件、2.0 MB 源码，删 `main.cpp`/`universal/`）；`ios/XQPikafishBridge.{h,mm}`；Swift 模块加 `pikafishBegin/pikafishCancel/searchPikafish` 与 `usesPikafish` 常量；`gameEngine.ts`/`useGame.ts`/`App.tsx`/`analysisClient.ts`/`analysisClient.web.ts` 加 `'pikafish'` 选项；`app.json` 加 `UIFileSharingEnabled`/`LSSupportsOpeningDocumentsInPlace`；podspec 收源码并设 `PIKAFISH_NO_SHM=1 USE_NEON=8 IS_64BIT=1`（不设 `USE_NEON_DOTPROD` 以兼容 A11）。

**Pikafish 侧 4 处 patch**：`Network::load(std::istream&)` 改 public；`Network::verify()` 由 `exit(EXIT_FAILURE)` 改为抛 `std::runtime_error`（否则 iOS 会杀 App）；`Engine::load_network_from_stream()` 新增（先把流读成 string，每个 NUMA replica 用自己的 seekable stream）；`Engine::verify_network()` 的 `onVerifyNetwork` 加空回调保护；`shm.h` 加 `PIKAFISH_NO_SHM` 走本地内存回退。

**本机验证结果**：`npx tsc --noEmit`、`npx expo lint` 通过；改动源码与桥接 C++ API 经 `g++ -std=c++17 -fsyntax-only` 通过。协议实测：案例 FEN `3k5/9/5N3/9/9/9/7c1/3AB3B/9/3AK4 w - - 0 1` ↔ 十六进制 `000c00000/…/000450000` 往返一致；`quietPlies=30` → FEN rule60 `60`；`pikafish.exe` 对案例 `go movetime 300` 给 `bestmove f7d6`，映射为项目 `5233`，且 `5233` 在 `chess-cpp legal` 输出的合法着法表内 → 坐标系与棋子字符映射正确。

**未验证**：iOS arm64 静态库编译、真机 nps、`shm`/NUMA 在 iOS 沙盒的运行时行为、设备上 61 MiB NNUE 加载与内存水位。使用说明与口径差异见 `modules/xiangqi-engine/README.md`。

补充：最终桥接没有调用新增的 `load_network_from_stream()`，而是把 `pikafish.nnue` 路径作为 `Engine` 构造参数，让 `get_default_network()` 在构造时加载（`CommandLine::get_binary_directory()` 取 `parent_path()`），再用 `verify_network()` 确认。这样省掉 `modify_and_replicate()` 的一次 61 MiB 拷贝；`load_network_from_stream()` 作为备选入口保留在 vendor 源码中。
