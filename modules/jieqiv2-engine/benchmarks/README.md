# JQ2 配对实战与回放验证

本报告记录 C++ 信息集引擎的实测结果。测试覆盖普通揭棋与全明随机开局，以下棋力表使用普通揭棋，所有对局都由程序离线生成。应用的「自动」沿用经典 V2.2.0，三个 JQ2 档位可在「揭棋 → AI 对战 → 设置」中选择。

## V1.0.1 三档实战

两组比赛共用种子 672531 至 672550 的 20 副牌，每副交换红黑各打一局。双方每步均可用 1,000 毫秒，每组 4 路并行，在同一台 Windows x64 机器上同时运行。表中统计前一档的结果，胜得 1 分，和得 0.5 分。

| 比赛 | 胜 / 和 / 负 | 执红 | 执黑 | 得分 | 约 95% 配对区间 | 逐手记录 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 进阶对入门 | 35 / 2 / 3 | 18 / 1 / 1 | 17 / 1 / 2 | 90.0% | 80.3%–99.7% | [2,538 手](results/selection-static-basic-1000.jsonl) |
| 高级对进阶 | 29 / 1 / 10 | 17 / 1 / 2 | 12 / 0 / 8 | 73.8% | 62.8%–84.7% | [4,194 手](results/selection-tactical-static-1000.jsonl) |

JS 和 C++ 裁判独立回放了 80 局、6,732 手和 13,624 份双方视角。两边结果一致，所有手均为合法着法，至少完成一次模拟，引擎报告的搜索时间都没有超过 1,000 毫秒。计时不含网页传输、进程启动或动画。换色对照支持本次档位顺序。样本只覆盖这一批普通揭棋开局，不能据此推算固定等级分或其他时限的胜率。

在 `modules/jieqiv2-engine` 目录可用以下命令重新比赛，或用最后一行复核保存的记录。固定时间的搜索会随 CPU 负载变化。

```powershell
node benchmarks/match.mjs --a static --b basic --pairs 20 --ms 1000 --seed 672531 --jobs 4 --trace > build/selection-static-basic-1000.jsonl
node benchmarks/match.mjs --a tactical --b static --pairs 20 --ms 1000 --seed 672531 --jobs 4 --trace > build/selection-tactical-static-1000.jsonl
node benchmarks/verify.mjs benchmarks/results/selection-static-basic-1000.jsonl benchmarks/results/selection-tactical-static-1000.jsonl
```

## 历史策略对照

表中胜、和、负与得分都从 JQ2 战术版的角度统计。胜得 1 分，和得 0.5 分。每个开局使用同一副牌打两局，双方交换颜色。得分为所有对局的平均分，和单独统计的胜率有区别。

| 对手 | 每步预算 | 开局对数 | 胜 / 和 / 负 | 得分 | 约 95% 配对区间 | 逐手记录 |
| --- | --- | ---: | --- | ---: | ---: | --- |
| M3 基础版 | 256 次模拟 | 64 | 127 / 0 / 1 | 99.2% | 97.7%–100% | [棋谱](results/basic-256.jsonl) |
| M3 基础版 | 25 ms | 48 | 91 / 2 / 3 | 95.8% | 92.2%–99.5% | [棋谱](results/basic-25ms.jsonl) |
| 静态评估版 | 50 ms | 48 | 62 / 6 / 28 | 67.7% | 59.3%–76.1% | [棋谱](results/static-50ms.jsonl) |
| V2.2.0，对照组 | 1,000 ms | 24 | 28 / 4 / 16 | 62.5% | 52.7%–72.3% | [棋谱](results/legacy-1000ms.jsonl) |
| V2.2.0，独立复核组 | 1,000 ms | 24 | 30 / 1 / 17 | 63.5% | 50.7%–76.4% | [棋谱](results/holdout-1000ms.jsonl) |
| **V2.2.0，两组合计** | **1,000 ms** | **48** | **58 / 5 / 33** | **63.0%** | **55.0%–71.0%** | [合并统计](results/paired-1000ms.json) |

- 在相同时间下，战术版对 M3 和静态版均有明显收益。固定 256 次模拟时，战术版平均用时 15.595 ms，基础版 1.530 ms。这一行只对比同样模拟次数下的决策质量。归档程序从 5 路并发改为 3 路复测了 128 局，5,409 手的着法、完成模拟数、节点数和深度均与首次记录一致。
- 静态评估版仍有位置评估、行动排序和逐步加宽。把局部深度与静态搜索深度都置零，也会关闭根节点的战术预查和两手先验。因此这组数据衡量的是联合改动。
- 过往开发构建还用同一战术策略对战 V2.2.0。25 ms 下 32 对开局为 19 胜 1 和 44 负，得分 30.5%，区间 19.1%–41.8%。100 ms 下 40 对开局为 40 胜 5 和 35 负，得分 53.1%，区间 40.9%–65.3%。短时预算仍是弱点。两次实验使用的开局种子不同，且后续加强了输入和终局校验，这两组只作开发参考。
- 探索系数与先验强度是当前实验参数。早期在另一组 48 对开局上比较探索系数 0.30 和 1.1，每步 512 次模拟，得分 53.6%，区间 44.3%–63.0%。每步 25 ms 比较启用与关闭先验，48 对得分 47.9%，区间 39.9%–55.9%。这两组数据尚不足以认定某个参数最优。

每对先取两局得分的平均值。设共有 `n` 对，均值为 `m`，配对平均分的样本标准差为 `s`，区间为 `m ± 1.96 × s / √n`，截到 `[0, 1]`。只有一对或样本没有变动时报告 `null`。这是正态近似，尤其在接近满分或开局数量较少时应谨慎解读。结果取决于开局、对手、预算、机器负载和编译版本。

## 逐手核验与性能

表中的五批实战合计 **416 局、26,731 手、54,294 份双方观察**。两套裁判的回放结果全部一致，没有非法行动。固定时间的四批均未观测到超时。表中合计行只汇总两批 V2.2.0 对局。

每步 1 秒的两批中，JQ2 使用 Windows x64 归档版 1.0.0，原版使用 V2.2.0 源码构建的 `jq2-reference`。JQ2 执红 30 胜 3 和 15 负，执黑 28 胜 2 和 18 负。JQ2 的 4,420 次决策平均用时 995.908 ms，最长 997.686 ms，均完成至少一次模拟。V2.2.0 的 4,409 次决策平均 966.974 ms，最长 992.914 ms。两组都使用 8 路并发。本机这批开局中，JQ2 在 1 秒预算下占优。其他时限、设备或开局仍需单独测试。

首次 1 秒实战时，多进程同时记录到从几十秒到几小时的异常计时，另一次执行中断。这两次均未纳入表中统计。对照组用归档版从种子 854331 重新跑完全部 24 对，未按胜负筛选。复核组使用另一批种子，从 23122301 开始，策略参数保持不变。

1. 逐个开局由旧 TS 裁判按种子重新发牌。离线回放程序 `jq2-bench --replay` 读取同一副牌，用新 C++ 裁判独立执行每手，并校验增量哈希和保存再加载。两边共用棋盘约定，规则实现分别是 TypeScript 和 C++。
2. 在开局及每手之后核对双方 `JQ2` 视角，包含可见身份、吃子记录、将军、计数和终局。再对照换色、着法、耗时、节点、胜和负及配对区间。`verify.mjs` 回放记录中的着法，不会重新花 1 秒搜索每步。
3. 20 盘随机走子共核对 1,963 个局面、46,688 个合法候选。C++ 另有 6,191 手回滚测试。信息隔离用例将底牌和对手暗吃身份设为一经读取就报错的字段。8 盘棋还核对了 1,352 份经房间规则过滤的视角。红黑各 8 次交换己方已被暗吃的棋种与盘上暗子身份，受测方的观察、搜索统计和分数均不变，吃子方可以看到差异。
4. 普通库存抽样 50,000 次，黑方 1 号槽的兵频率为 33.47%，理论值为 1/3。约束抽样另测 20,000 次，48 组小库存逐项枚举校验边缘概率与熵。战术回归包括 8 个可避免被绝杀的局面以及「马五进三」后的 3 种暗吃记录。

在 Windows x64、i9-13900HX、GCC 16.2.0 Release（`-O3`）、Node.js 24.9.0 上单独运行了 [一秒基准](results/benchmark.json)。每个局面只测一次，吞吐随硬件和负载变化。另在 GCC 13.2 Release 和 Clang 22 Debug 下通过了 C++17 无扩展构建及四组 CTest。普通抽样为每秒 5,121,678 次，约束抽样为每秒 3,296,180 次，落子再撤回为每秒 2,253,800 次。这些微基准不包括建树和局面估值。

| 局面 | 完成模拟 | 信息集节点 | 最长路径 | 用时 | 选择 |
| --- | ---: | ---: | ---: | ---: | --- |
| 揭棋开局 | 46,367 | 4,096 | 6 手 | 996.428 ms | 64 → 1 |
| 随机全明开局 | 5,152 | 2,091 | 9 手 | 995.675 ms | 56 → 2 |
| 马五进三，暗吃炮 | 12,295 | 3,994 | 9 手 | 996.125 ms | 车五平七吃马 |
| 马五进三，暗吃相 | 13,540 | 4,096 | 8 手 | 996.156 ms | 车五平七吃马 |
| 马五进三，暗吃兵 | 12,787 | 4,096 | 8 手 | 996.168 ms | 车五平七吃马 |

`nodes` 是信息集树的节点数，`depth` 是走得最远的模拟手数。局部搜索的 `localNodes` 与先验搜索的 `priorNodes` 单独记录。V2.2.0 返回的是另一套搜索的节点与深度，无法直接换算。耗时采用各引擎报告的搜索时间，不含进程启动与行协议通信。`timeOverruns` 统计超过预算的手数，超时仍保留原对局结果。

## 复现命令

先在仓库根目录执行 `npm run jieqiv2:test`。以下示例使用 PowerShell 7.4 以上，在 `modules/jieqiv2-engine` 目录运行。Windows 以外的平台可使用本地构建并省略归档路径。输出棋谱时直接用 `node` 或 `npm run --silent`，避免把 npm 的标题写进 JSONL。

```powershell
Set-Location modules/jieqiv2-engine
$archive = '../jieqi-engine/release/jieqiv2/v1.0.0/jieqiv2-ai.exe'
node benchmarks/check-release.mjs
node benchmarks/benchmark.mjs --ms 1000
node benchmarks/benchmark.mjs --iterations 256
node benchmarks/verify.mjs benchmarks/results/basic-256.jsonl benchmarks/results/basic-25ms.jsonl benchmarks/results/static-50ms.jsonl
node benchmarks/verify.mjs --combine benchmarks/results/legacy-1000ms.jsonl benchmarks/results/holdout-1000ms.jsonl
```

`check-release.mjs` 在归档对应的平台上比较本地构建和最新归档。固定搜索种子 917，在 17 个局面上分别检查同步和分片 JS 的 96 次模拟以及三档 C++ 各 256 次模拟，忽略耗时，比较同一实现归档前后的协议、候选和统计。运行该命令时请清除 `JIEQIV2_CPP_EXE`，否则有可能两次都运行归档程序。

```powershell
node benchmarks/match.mjs --b basic --pairs 64 --iterations 256 --seed 762908 --jobs 5 --trace > build/basic-256.jsonl
node benchmarks/match.mjs --b basic --pairs 48 --ms 25 --seed 787331 --jobs 5 --trace > build/basic-25ms.jsonl
node benchmarks/match.mjs --b static --pairs 48 --ms 50 --seed 913875 --jobs 5 --trace > build/static-50ms.jsonl
node benchmarks/match.mjs --a-exe $archive --b legacy --pairs 24 --ms 1000 --seed 854331 --jobs 8 --trace > build/legacy-1000ms.jsonl
node benchmarks/match.mjs --a-exe $archive --b legacy --pairs 24 --ms 1000 --seed 23122301 --jobs 8 --trace > build/holdout-1000ms.jsonl
node benchmarks/verify.mjs --combine build/legacy-1000ms.jsonl build/holdout-1000ms.jsonl
```

`--combine` 先逐份验证，再从换色对的分数重新计算总体区间。它要求两份记录的版本、策略、预算和开局模式相同，拒绝重复发牌。早期的三组基础与静态评估对照在引入 `versions` 字段前生成，可单独回放。

| 参数 | 用法 |
| --- | --- |
| `--a`、`--b` | 可选 `tactical`、`static`、`basic`，默认战术版对基础版。`--b legacy` 仅用于固定时间，经 `jq2-reference` 调用现有 V2.2.0 源码构建的 JQ1 引擎。双方均为常驻进程。 |
| `--a-exe`、`--b-exe` | 可分别指定实现 JQ2 批处理协议的两个可执行文件。对照 `legacy` 时不传 `--b-exe`。未指定时优先使用 `JIEQIV2_CPP_EXE`，然后找本地构建及归档。 |
| `--seed`、`--search-seed` | 前者是第一副牌的种子，每对递增 1。后者独立控制双方 JQ2 的模拟随机流。发牌种子不会交给引擎。 |
| `--iterations`、`--ms` | 固定模拟次数或固定毫秒数，二选一。固定次数更适合复现，固定时间更接近使用体验。配对工具不传参数时用 128 次模拟，引擎本身默认 1,000 ms。 |
| `--pairs`、`--jobs`、`--open` | 每对打两局。`--jobs` 设置并发对局数。`--open` 使用原有合法的随机全明开局。 |
| `--exploration`、`--prior-weight`、`--risk`、`--depth`、`--qdepth` | 分别修改 A 的探索、先验、风险惩罚、局部深度和静态搜索深度。B 可用 `--baseline-exploration` 和 `--baseline-prior-weight`。 |
| `--trace` | 保存供离线回放使用的棋谱。每手记录 `[完成模拟数, 节点数, 深度, 毫秒]`。旧版没有模拟次数，记为 `null`。最后一行是汇总，并行时根据 `index` 恢复顺序。 |

## 自弈与样本导出

```powershell
node benchmarks/match.mjs --a tactical --b tactical --pairs 8 --iterations 256 --seed 902101 --search-seed 17 --trace > build/selfplay.jsonl
node benchmarks/verify.mjs build/selfplay.jsonl
node benchmarks/training.mjs build/selfplay.jsonl --split train > build/train.jsonl
node benchmarks/training.mjs build/selfplay.jsonl --split test > build/test.jsonl
```

以上 8 对自弈实测得到 1,608 条样本，训练集 1,394 条，测试集 214 条。开局按对切分，样本条数随每局手数而变。

原始 `--trace` 棋谱含完整发牌，仅供离线裁判和回放使用。`training.mjs` 先校验整批棋谱，再逐手生成 `{ input, target: { from, to, outcome } }`。`input` 只含落子前当前行动方的 JQ2 观察，不带发牌种子、真实底牌、对手私有记录或以后的着法。`outcome` 从该行动方视角取胜 1、和 0、负 −1。

`--split train` 取前 `floor(0.8 × 开局对数)` 对，`test` 取其余，`all` 导出全部。换色的两局始终分在同一侧。合并多批时需使用不重叠的种子范围，以免同一副牌跨集合。相同版本、相同搜索种子与固定次数的自弈会产生重复棋谱，适合复现检查。采集多样样本时可更换开局和搜索种子、对手版本或策略。此工具生成监督训练样本，不会训练或加载神经网络权重。
