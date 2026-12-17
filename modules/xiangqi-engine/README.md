# 象棋引擎

项目内的 C++17 源码位于 `src/`。桌面服务和 iOS 原生模块共享走法、局势评估、搜索、禁着和残局图实现。桌面程序入口位于 `cli/`，iOS 的 CocoaPods 构建只编译核心及 `ios/` 桥接源码。

## 局面和走法

C++ 主局面为每方和每种有色棋子维护 90 位位棋盘，以两个 64 位整数表示。行、列占用掩码供车炮查表使用。另有每格一个字节的索引，用于直接查询落点棋种。落子和撤销同时更新这些表示。吃子时，落点上的棋子换了归属，该格仍计为已占用。

生成合法着法时，按格序枚举行棋方位棋盘里的棋子。车、炮从行列占用查出直达格及隔一子的格子，马、象按马腿和象眼筛选。普通走法、只吃子和是否至少有一着共用这一路径。需要验证将帅安全时，生成器只读当前局面，计算走后的占用。可用 `ctest --test-dir modules/xiangqi-engine/build/release -R bitboard-parity --output-on-failure` 对照独立的数组规则实现，检查着法顺序及走子、撤销后的状态。

## 桌面及网页

安装 CMake、支持 C++17 的编译器后，在应用根目录运行：

```sh
npm run engine:build
npm run engine:test
npm run engine:serve
```

残局协议与建表测试还需要 Python 3。网页使用 8787 服务。环境变量 `CHESS_CPP_EXE` 可以覆盖默认可执行文件。

`chess-tablebase` 负责离线逆推、读盘复验和按块查询。`npm run tablebase:build` 生成移动端内置表及对应原表，`npm run tablebase:build -- --all --reuse --jobs 2` 分阶段复用并扩展到五子。`npm run tablebase:benchmark -- --audit` 用实际对局历史回放，并以 JS 的上下界搜索交叉复核 C++ 规则证明。原有 `chess-endgame` 仍负责按需生成局面图。详见[精确残局表](../../docs/xiangqi-tablebase.md)和[本地残局库](../../docs/xiangqi-endgame-library.md)。

Windows 上切换已有构建的工具链时，先保留原构建目录，用空的 `build/release` 配置。使用 MinGW-w64 和 Ninja 构建 x64 版本时，可在 64 位工具链的终端运行以下命令。`g++ -dumpmachine` 应显示 `x86_64-w64-mingw32`。

```sh
cmake -S modules/xiangqi-engine -B modules/xiangqi-engine/build/release -G Ninja -DCMAKE_CXX_COMPILER=g++ -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXE_LINKER_FLAGS=-static
npm run engine:build
npm run engine:test
```

桌面原生 Release 构建会在配置时检查 x86 编译器和本机 CPU 能否使用 POPCNT。把程序分发到其他机器时，可在 CMake 配置命令中加 `-DXIANGQI_NATIVE_POPCNT=OFF` 生成通用版本。交叉编译和移动端不启用这个参数。

### 经典搜索的开中残局权重

在每个评估节点上，`src/eval_phase.hpp` 只看当前盘面，计算总和为 16 的三个权重。同一局面经不同着法顺序到达，权重相同。走过又回到原位的棋子按当前占位计算。可用 `chess-cpp search start red 4 0 1 --fixed-depth --diagnostics lite` 查看根局面的 `position.classicalPhase`，`deep` 输出相同字段。

| 权重 | 计算方法 | 对经典评估的影响 |
|---|---|---|
| 开局 `opening` | `max(0, min(16, 2 × (M − 8), 5 × H))` | 马未出动、角车受阻的惩罚随出子和兑子减弱 |
| 中局 `middlegame` | `16 − opening − endgame` | 以原有子力、活动性、将帅安全等评分为基准 |
| 残局 `endgame` | `clamp(6 × (8 − M) − P − ceil(G / 2), 0, 16)` | 逐步计入马的安全格和宫区控制、将帅助攻、过河兵的位置，降低士象估值。仅在双方都无车时减轻将帅离位惩罚 |

`M` 为双方车数的两倍加上马炮总数，初始为 16。`H` 是双方在本方原位上的同种车马炮数，初始为 12。`P` 是双方兵卒总数，`G` 是士象总数。开局与残局修正合并后对称舍入一次。炮封将门在 `M` 为 4、3、2 时分别加 0、7、14 分。单炮、少子堡垒、空着裁剪和残局图仍各自按具体子力条件处理。

例如，双方主力全部出动，即使没有兑子也按中局评估。实战局面 `f328586` 有 7 兵卒、8 士象，红车吃炮使 `M` 从 6 降到 5，残局权重从 1/16 升到 7/16，避免一手棋触发全部残局加分。还保留了兵卒和士象时，同样的车马炮组合会更晚进入残局。

`evaluate()`、JS 对照、v1 特征和显式 `--weights` 使用原来的阈值，NNUE 独立评估。训练采样和云库查询沿用各自的子数、手数条件。两者的阶段标签不能直接作为经典搜索的权重。详见[测试与教师评分](../../play/benchmarks/phase-eval-2026-12-13/report.md)。

### 单马对过河兵的守和棋形

除将帅和士象外，双方只剩单马对单兵时，经典搜索会检查兵方能否同时应将和保兵。将帅须在底线或次底线，同一路的另一格不能被己子占住。刚过河的兵须在一、二、八、九路，且与己方将帅横向相隔至少三格，避免被马将军抽兵。再进一格后，兵可在一至三路或七至九路横移，避开士象。若轮到马方且能合法吃兵，仍按常规评估。

符合守和条件时，只将偏向马方的静态分调整为 0，保留兵方优势。搜索继续检查吃子、杀棋、重复和未吃子计数，评估本身不会结束对局。`engine-tests` 中的 `checkHorsePawnShelter` 从 `4k1b2/4a4/4ba3/9/8P/9/9/5n3/9/3A1K3 b` 开始复测。固定搜索 12 层，「马6进8」的红方评分从 −759 变为 0，随后「帅四平五」和「帅四进一」都能守和。

### 评估性能基准

在仓库根目录运行。基准读取 24 个固定局面，枚举每个局面的一步合法后继，每轮共评估 778 个局面。最后一个参数可选，传入模型路径会额外测量 NNUE 累加器重建、已备好累加器的推理，以及走子、增量评估和撤销。

```powershell
cmake --build modules/xiangqi-engine/build/release --config Release --target eval-bench
./modules/xiangqi-engine/build/release/eval-bench modules/xiangqi-engine/tests/js-positions.tsv 200 modules/xiangqi-engine/models/xiangqi-v3.nnue
```

经典评估基准使用与默认搜索一致的 `Position::searchScore()` 和 `AttackState::searchScore()`。`chess-cpp eval BOARD SIDE --search-score` 输出红方视角的经典搜索静态分。新校准来自 Fairy-Stockfish 教师局面分，按红黑双方的车、马、炮、象、士数量和将帅是否离开底线中点计算，在堡垒折减前应用。默认 `eval BOARD SIDE`、`features` 和 `evaluate()` 继续提供 JS 对照与 v1 训练使用的基准分。显式 `--weights` 包括全零文件均使用 v1 基准，NNUE 沿用自己的评估。三个评估通道的置换表键分开。

程序先预热，各路径按相同顺序评估局面并核对分数校验值。`batch_median_ns_per_eval` 和 `batch_p95_ns_per_eval` 分别取各轮平均单次耗时的中位数和第 95 百分位，单位为纳秒。对比版本时使用相同的 Release 编译参数、局面、轮数和模型。完整搜索可另用 `chess-cpp search start red 6 0 1 --fixed-depth` 对照着法、分数、节点数和耗时。

逐棋子耗时可用单独的 Release 构建在真实搜索中抽样。下面的命令在 Windows 上按开局、中局、残局各测 60 个根局面，并与普通构建逐局核对首选、分数、深度和节点数。

```powershell
cmake -S modules/xiangqi-engine -B modules/xiangqi-engine/build/piece-profile -DCMAKE_BUILD_TYPE=Release -DXIANGQI_PROFILE_PIECES=ON
cmake --build modules/xiangqi-engine/build/piece-profile --config Release --target chess-cpp
python scripts/profile-piece-scores.py modules/xiangqi-engine/build/piece-profile/chess-cpp.exe docs/nnue-v4-holdout.jsonl --depth 7 --per-phase 60 --repetitions 3 --reference modules/xiangqi-engine/build/release/chess-cpp.exe
```

每 127 次手工评估抽取一次，按棋种计量红黑双方的评分循环，并扣除空计时间隔。`percent_of_group_time` 的分母为车、马、炮、兵和将帅五组的合计耗时。攻击图刷新、士象摆位、子力协调等共享计算在这些循环外。各阶段按根局面标签归类。

下表为本次炮、马评分优化前后的耗时，单位是每次采样评估的纳秒数。Windows x64、i9-13900HX、GCC 16.2 Release，每个阶段使用全部 60 个根局面。同一核心上交替运行两个版本，固定 7 层，各跑 3 轮，各采样 282,033 次。

| 棋种 | 开局（前 → 后） | 中局（前 → 后） | 残局（前 → 后） |
|---|---:|---:|---:|
| 车 | 29.2 → 30.5 | 21.4 → 21.7 | 15.0 → 14.4 |
| 马 | 17.3 → 16.8 | 17.8 → 14.9 | 20.4 → 9.3 |
| 将帅 | 5.4 → 3.6 | 8.1 → 6.2 | 15.0 → 14.5 |
| 炮 | 67.4 → 48.5 | 53.7 → 37.7 | 25.2 → 15.6 |
| 兵卒 | 20.8 → 20.8 | 25.1 → 25.9 | 21.0 → 22.7 |

普通 Release 构建在另选的 42 个局面上搜索至最多 7 层，两版每轮均访问 3,505,789 个节点，首选着法和分数逐局一致。5 轮交替对照的总耗时中位数从 2,034 ms 降到 1,981 ms。

后续变化格更新在两组完整搜索对照中分别节省 0.57% 和 0.40% 的耗时。200 ms 换色赛共 180 盘，通过预设的 −50 Elo 回退检验。[变化格、炮与兵卒的逐项验收记录](../../play/benchmarks/xiangqi-eval-refresh-2026-12-11/report.md)

### 搜索开关对照

#### B0 搜索诊断

在项目根目录运行下面的命令。前两条在同一局面与相同深度对照 LMR 和 PVS 的交互，第三条查看某个根局面的细节，第四条按访问节点数比较决策。

```powershell
$engine = './modules/xiangqi-engine/build/release/chess-cpp.exe'
& $engine search start red 7 0 1 --fixed-depth --diagnostics lite --experiment-id depth7
& $engine search start red 7 0 1 --fixed-depth --diagnostics lite --lmr 0 --pvs 1 --experiment-id depth7
& $engine search start red 7 0 2 --fixed-depth --diagnostics deep --position-id start
& $engine search start red 32 0 1 --nodes 60000 --diagnostics-table lite
```

普通搜索沿用现有输出。选择 `--diagnostics lite` 或 `deep` 时，每次搜索结束只写一个 JSON 对象。`--diagnostics-table` 输出便于终端查看的摘要。Lite 使用工作线程私有计数器，在迭代边界记录累计时间与访问节点数。Deep 额外计时并保留根着尝试，每个线程最多留一个选定内节点的排序快照。JSON 中未采集的字段和分母为零的比率为 `null`。

- **节点。** `mainSearch` 统计以正剩余深度进入的访问，`qsearch` 统计以零或负深度进入的访问，包含提早返回的节点。两者之和等于搜索返回的节点数。CLI 直接解出的少子残局用 `graphPositions` 单列。根着调用不重复计入节点。每轮的 `nodesDelta` 包含未完成轮实际花掉的节点。隔离复核的节点计入实际执行该候选的线程和全局总数。
- **重搜。** LMR 的恢复深度重搜与 PVS 的全窗口重搜分别在调用处计算子树节点差。若先降深再重搜，随后又进入全窗口，`lmrToPvsResearch` 记录这次交互。子树可在更深处再次触发机制，机制成本是包含后代的工作量，相加可能重复。判定机制收益需用相同局面、深度或预算，对比启用和关闭机制的版本。
- **排序。** 首着截断率的分母是发生截断的主搜索节点。首着成功率的分母是至少搜完一着的主搜索节点。Deep 的原始排序排名从 1 开始。PV 是已发布根着和可从当前代置换表还原、符合规则键且合法的精确界续着前缀。历史程序只导出首着，完整 PV 可在新程序的 Lite 与 Deep 之间核对。
- **对照。** `--pvs`、`--lmr`、`--tt`、`--nmp` 均接受 0 或 1，默认开启。关闭 PVS 时，后续着使用父窗口，启用的 LMR 仍独立降深并按需恢复。精确节点预算 `--nodes N` 使用单线程并包含根着复核。固定深度与固定时间均支持多线程。正式速度比较使用无诊断版本，Lite 开销另做配对测量。
- **浅层剪枝。** Deep 记录 futility、反向 futility 实际剪枝以及 razoring 尝试和截断时的分布。剩余深度按 0、1、2、3、≥4 分桶。静态分与窗口的距离按 <128、128–255、256–383、384–511、512–767、768–1023、≥1024 引擎分分桶。`AlphaGap` 为 alpha 减静态分，`BetaGap` 为静态分减 beta。

报告的 `seldepth` 取所有工作线程和隔离根着复核到达的最大 ply。`rootCalls` 包含隔离复核中的候选调用，Deep 的 `workers[].roots` 保留外层迭代的逐着明细。搜索窗口能直接区分宽窗和窄窗，当前引擎没有传递 Cut / All 的预期节点类型。TT 截断数和 NMP 截断数均可直接观测，净节省的节点要从开关对照求得。

[B0 基准、决策质量与复算数据](../../play/benchmarks/search-diagnostics-b0-2026-12-11/report.md)

#### 往返将军和停一手后再将

开启 `rootHeuristics`、有多着可选且提供了可逆历史时，引擎检查最近的将军和应将能否原路走回。如果双方各停一手，只有旧的四步将军循环仍能在新盘面合法重演，才会降低重启该循环的优先级。单独一张盘面或哈希列表不足以触发这项判断。云库遇到这类着法时交给本地搜索比较。长将、长捉和重复和棋仍按原规则裁定。

主搜索和独立复核都记录以下计数。同一分支在不同迭代或重搜中可重复计数，不能直接当作实际对局中的循环次数。

- `returnChecks` 记录原本可获得将军延伸、但对手能合法原路应回的回头将。这些着法照常搜索，不额外延伸。
- `closedCheckLoops` 记录一次应将确实让棋盘和行棋方回到四个半回合之前的单方将军循环。此时将军方的普通估值扣 36 分。
- `rootCheckPenalties` 记录停一手后重启原将法的根着尝试。该着普通估值扣 24 分。这两项扣分均保留正负号、和棋与已证明胜负的分数，只有一个候选时不启用。

[搜索节点、主变与换色赛复算](../../play/benchmarks/check-loops-2026-12-14/report.md)

#### 根节点复核与走法生成

启用 `--root-verification 1` 时，经典评估从第 7 层开始复核首选变化，目标深度为 6 层时只复核最后一层。NNUE 和外部权重从第 5 层开始复核。所有评估在目标深度不超过 5 层时保留逐层复核。限时搜索在主搜索剩余时间超过 100 ms 时才启动复核。整步的各轮复核共用时间预算，首次启动时取整步时间的 15% 与上限两者中较小的值，每次预留 1 ms 给时钟轮询和递归返回。通常上限为 150 ms。若首次复核属于下面的强制性威胁，上限增至 600 ms。后续复核只可用剩余额度，普通着每轮最多用 150 ms。固定深度不受时间限制，`--nodes` 仍对主搜索和复核合计生效。

经典评估的限时搜索从第 8 层起，若新着吃子、将军或用车从新方向攻击对方无根马炮，记为强制性威胁（`forcing`）。主搜索领先分数本身不会增加预算。主搜索有空闲工作线程时，这类复核由主线程和一个工作线程同时搜索两着（`parallel`），按实际经过时间扣预算。经典双线程限时搜索也会在第 7 层并行复核，根局面残局权重至少为 8/16 时延续到第 9 层。并行本身不增加预算。其余情况依次复核，固定深度与节点预算继续串行复核。

复核只搜索通过根节点过滤的两着，每个候选使用新的历史表和临时置换表，复用主搜索已经取得的只读残局证明。两着都完成才比较分数，同分保留前一轮的首选。单个候选提前证明胜负或和棋也算完成，诊断保留其实际深度。进入复核深度后，若预算耗尽、剩余时间不足、超时、取消或仅完成其中一着，保留上次发布的着法、分数、主变和深度。即使连续多轮主搜索支持换着或已到目标层，也不能跳过比较。主搜索仍可继续加深原首选，或发布已证明的结果。显式指定浅层目标并给出不超过 100 ms 的时限时，换着也受这条限制。

限时多线程搜索中，主搜索新首选经隔离复核确认胜出，只要有一项领先至少 25 个引擎分，通常就能在当前层发布。主搜索与完整复核的优势都不足 25 分时，若原首选已搜到第 5 层，通常再等一轮确认。若本次完整比较已用去开始时可用预算的至少一半，且两次搜索都领先至少 13 分（25 分的一半向上取整），就直接采用已经完整复核的胜者。满足上述强制性威胁条件时，仍要求主搜索领先至少 13 分，但复核只需严格胜出。经典评估在第 8 层起以及双线程的第 7 层，若原首选将军（`checkingIncumbent`）且新着不满足强制性威胁条件，不能仅凭预算紧张免去等待。连续两轮完整复核均支持同一新着，或目标层已完整复核时，免于额外等待。中间任何一次跳过或中断都会清除上轮的确认记录。

经典双线程限时搜索还有三种可以提前发布的情形。两着必须完整复核，新着在主搜索和独立复核中都胜出，原首选不得将军。以下分差均为引擎内部分数，与外部教师的 cp 分开计算。

- 第 7 层主搜索领先至少 7 分，独立复核领先至少 19 分。
- 第 8、9 层根局面残局权重至少为 8/16 时（`pairedEndgame`），主搜索领先至少 13 分，独立复核领先至少 19 分。即使并行复核耗时不到可用预算的一半，也可以当轮采用。
- 第 8、9 层的残局兑车（`rookExchange`）要求根局面残局权重至少为 8/16，车、马、炮、兵卒合计不超过 6 枚。己车安静着从新方向攻击无根车，对手可合法吃车，己方能合法回吃。主搜索领先至少 19 分，两次领先合计至少 25 分。兑车本身不触发额外延伸或增加复核预算。

经典双线程限时搜索在残局权重至少为 8/16 时，对第 8、9 层的将军线路另作保护。原首选将军，新着既不吃子也不将军，且主搜索与完整复核的领先都不足 50 分时，标记 `confirmCheckingLine`。即使新着威胁无根马炮，也要等连续两轮完整比较支持它，或达到指定目标层并完成复核。诊断中的 `deferred` 表示本轮是否实际等待。

经典双线程残局的第 9 层若仍以同一安静着领先，且第 7 或 8 层完整复核曾把吃子首选换成这着，会检查原吃子着的分数上界。当上界距首选不超过 25 分时，用当层空出的复核机会重新独立比较两着。`captureUpperGap` 记录上界与首选的差距，`mainLead` 记 0。上界不能作为领先证据。已有新首选、现有首选将军或吃子时均不触发。该比较仍受原有时限与累计预算约束。

如果本轮主搜索新首选比原首选至少高 25 个引擎分，且记录了针对原首选的最佳应着，复核原首选时会保护这一步应着。保护只在开启 LMR、目标深度至少 4 层、最后一轮复核的第一步应着生效。该着仍需合法生成、照常排序和独立计分，只免去晚着降深。主搜索的置换表和历史评分仍与复核隔离。诊断中的 `protectedReply` 表示指定的应着，它也可能本来就无需降深。

Lite 与 Deep 的 `iterations[].rootVerification` 会列出状态、实际耗时、可用预算、访问节点和两着各自完成的深度。`partial` 表示只有一着完成，或两着都返回时已超过复核时限，`timedOut` 单独标记是否触及时间限制。`skippedBudget` 和 `skippedTime` 也会记录原首选 `previous`、新候选 `challenger` 与 `mainLead`，只有实际启动复核才记录候选深度。`mainLead` 是同轮主搜索中新候选相对旧首选的领先分，旧着只有上界时取保守差值，缺少同轮旧着记录时取 0。完整复核提供两着的独立分数，`deferred` 表示是否因分差接近而再等一层。`publishedDepth` 指示实际发布的迭代，可能低于主搜索最后完成的层数。

经典评估的隔离复核里，在根着后的前 3 个半回合，只要搜索窗口宽于 1 分，走完后已过河的兵卒安静着就免于晚着降深。`pawnReplyProtections` 统计实际免除的次数。主搜索、NNUE 和外部评估权重不启用这项保护。

以下保护同时适用于主搜索和独立复核。

- 根着搜索深度至少为 3 层时，若车横移到己方将帅的直线上、两者之间无阻挡且车沿该线直攻对方士，非吃子、非将军着多搜两个半回合。`rookGuardExtensions` 统计次数。
- 对方第一步应着中，若炮从己方半场出发，起点受敌车直攻且受己车保护，沿同一辆己车的直线走后仍受其保护，这步安静着才可免于晚着降深。车的攻击和保护按无阻挡直线判断，炮着须合法、非吃子、非将军且非应将。`cannonReplyProtections` 只统计实际免除的降深。
- 对方应着以车贴身将军，且本方只有将帅不吃子避将这一种合法走法时，在主搜索的第 2 个半回合节点把该应将分支多搜两个半回合。若将军的车下一步直接攻击马或炮，该安静着免于晚着降深。`forcedEscapeExtensions` 和 `rookFollowupProtections` 分别统计两者。置换表规则键区分贴身将军节点和后续受保护的车。静态搜索不会触发这项延伸。

主搜索在剩余 1 至 2 层、已离开将军延伸范围且没有牵制延伸时，先单独验证并尝试置换表建议着。首次尝试未能截断才生成完整列表。诊断计数 `stagedMoves` 和 `stagedFallbacks` 分别记录首次尝试和补全列表的次数。同一次搜索内复用工作线程，从第二轮起先搜上一轮首选来收紧其余根着的搜索窗口。

实际使用两个工作线程时，由主线程在每次根搜索开始前按主变、吃子与历史分等排好候选。第 1 到 7 层先搜排序第一着，两个线程从同一初始下界出发，主线程接着搜第 3、5、7… 着，另一线程搜第 2、4、6… 着。两边各自更新搜索下界，完成后按原顺序比较结果。经典评估下，根局面残局权重至少为 8/16 时固定分工到第 9 层。后续层动态领任务和共享下界。

经典双线程固定分工时，首着搜完后，两边优先查自己的临时表，未命中时读取共享置换表。每个线程按需分配 8,192 个临时槽，优先保留较深条目。每个线程遇到自己的窗口上界才停止本轮分工，取消和超时仍同时生效。两边完成后，先合并负责第 2 着的线程，再合并负责第 3 着的线程。这样同轮写入时序不会改变另一线程的候选和下一轮历史。Deep 中的 `ttStores` 和 `ttReplacements` 在临时表写入时计数，合并时不重复计算。外部权重和 NNUE 维持原来的共享写入。热缓存、并发的独立搜索、限时中断和更深层的动态分工仍可能产生差异。

静态搜索中的交换判断按目标格反查回吃来源，逐个验证合法性，同一线程逐层复用列表。只有可能损失超过 250 分的吃子才需要做这项判断。启用前向剪枝后，从第二个候选起对非将军吃子应用差值剪枝和交换判断。普通安静着的排序分由本方历史分的一半与对应前一步的延续历史分的两倍相加得到。

置换表的双槽桶按 64 字节对齐，替换时每槽只读取一份快照。深度足够且规则键相同的下界或精确值达到 beta 时，在非静态的零窗搜索中可直接截断。该优化要求双方合计超过 4 个进攻子，并排除杀棋分。`ttLowerCutoffs` 单列这些截断，已计入 `ttCutoffs`。

[第一轮固定深度与换色赛](../../play/benchmarks/search-improvements-2026-12-12/report.md) · [浅层选着、双线程稳定性与 1 秒换色赛](../../play/benchmarks/paired-search-2026-12-12/report.md) · [根复核、搜索效率与教师校准对照](../../play/benchmarks/search-quality-2026-12-12/report.md) · [浅层战术、复核等待与 3 秒换色赛](../../play/benchmarks/tactical-search-2026-12-12/report.md) · [炮应着与复核预算回归](../../play/benchmarks/root-guard-2026-12-12/report.md) · [教师首选对照、并行复核与 5 秒换色赛](../../play/benchmarks/decision-quality-2026-12-13/report.md) · [第 7 层复核、双线程候选与残局换色赛](../../play/benchmarks/paired-endgame-2026-12-13/report.md)

#### 限时复核实验

`--adaptive-verification 1` 只对经典评估、单线程、启用 `--root-verification 1` 的限时搜索生效。比赛计划字段为 `adaptiveVerification`。默认关闭，`CHESS_CPP_STABLE_ROOT=1` 也不会打开它。固定深度、固定节点、外部权重、NNUE 和多线程沿用原策略。

从第 8 层开始记录整轮主搜索耗时，包含窗口失败后的重搜。若首选改变，旧着确实排在本轮首位，剩余时间超过 100 ms 且不超过本轮耗时的两倍，允许在本步原有额度之外再用至多 25% 的搜索时间，额外部分最多 300 ms。按实际用时从同一额度扣除，动用过额外时间后不会再次补发。始终受原落子截止时间限制，保留 1 ms 退栈余量。新旧两着的独立比较规则保持不变。

`--diagnostics lite` 的 `config.adaptiveVerification` 记录请求开关。符合条件的深层比较在 `iterations[].rootVerification` 中记录本轮主搜耗时 `mainIterationUs`、复核前余时 `timeLeftUs` 和预算是否实际放宽 `extended`。`budgetUs` 是本轮可用额度，`elapsedUs` 是实际用时。参见[一秒选着实验与复现步骤](../../play/benchmarks/decision-time-2026-12-14/report.md)。

#### 威胁排序、将军循环与近分复核

下面三个实验开关相互独立，默认都关闭。它们不修改长将、长捉或和棋规则。`CHESS_CPP_STABLE_ROOT=1` 不会自动启用这些实验。命令行接受 `0` 或 `1`，比赛计划在每一方的 `search` 中填写对应布尔值。[网页服务](../../docs/cpp-service.md#试用搜索改动)可在启动时用 `CHESS_CPP_SEARCH_QUALITY` 选择其中一项或多项。

| CLI | C++ 与比赛字段 | 适用范围 |
|---|---|---|
| `--threat-ordering` | `threatOrdering` | 根节点中，同为零优先级的静着里优先尝试至多一种应将的将军，以及较安全的攻车、马、炮着法。同时记录首着与对手应着的关联。已识别出往返将军的根局面暂停这两项排序。 |
| `--cycle-search` | `cycleSearch` | 需要 `--root-heuristics 1`、可重放的历史和多着可选。双方实际走回原局面后，按原折价精确换算窗口，推迟历史不匹配的旧将提示。保留应将原有的搜索深度和所有合法选择。 |
| `--tactical-verification` | `tacticalVerification` | 需要经典评估、`--root-verification 1` 和 `--lmr 1`。主搜索换了首选，原首选确实排在第一位，且新着领先不足 25 分时，在两边独立复核的最后一轮保护反击和同格连续吃子后的静着，免于晚着降深。沿用原预算，未比完仍保留上一轮。 |

下面复现第 460 题。黑方连将三次，双方各停一手，现在黑方可再次走车4进1。`--reversible` 依次传入可逆历史的起始棋盘、当时的行棋方、完整走法串。仅提供当前棋盘无法复现这段历史。

```powershell
$engine = './modules/xiangqi-engine/build/release/chess-cpp.exe'
$board = '000000000/000c00000/000000000/000000000/e00010000/007000000/700000000/000000000/00d800000/000050000'
$history = '000000000/000c00000/000000000/000000000/e00000001/007000000/700000000/000800000/d00050000/000000000,black,37384849383949483938484908288444'
foreach ($on in 0,1) {
    $d = & $engine search $board black 32 1000 1 --root-heuristics 1 --root-verification 1 --forward-pruning 1 --singular-extension 1 --no-root-graph --no-exchange-probe --reversible $history --threat-ordering $on --cycle-search $on --tactical-verification $on --diagnostics lite | ConvertFrom-Json
    $d.result | Select-Object bestMove,score,completedDepth,nodes,elapsedMs,pv
    $d.counters | Select-Object closedCheckLoops,closedCheckLoopNodes,narrowedCheckLoops,ignoredLoopHints,deferredLoopChecks
}
```

`closedCheckLoopNodes` 统计进入已识别闭环后访问的子树节点，同一路径的内层闭环不重复累计。`narrowedCheckLoops` 记录使用精确换算后窗口宽度为 1 的次数。`ignoredLoopHints` 与 `deferredLoopChecks` 分别统计忽略历史不匹配的旧将提示和推迟旧将排序的次数。`forcingCheckPriorities` 与 `materialThreatPriorities` 记录根节点识别到的候选数。`iterations[].rootVerification.tactical` 标记实际进入近分复核的轮次，`counterReplyProtections` 和 `postExchangeProtections` 统计取消晚着降深的次数。这些计数不能直接用于判断走法优劣。参见[等时搜索、独立评分和换色赛](../../play/benchmarks/search-quality-2026-12-14/report.md)。

#### 跨回合搜索与整盘复盘

经典评估打开 `rootHeuristics` 时，上一回合走过的安全炮可以继续参与本轮根搜索。对可逆历史里刚走过的同一枚车、马、炮，非将军着的节奏扣分乘以 `(16 − endgame) / 16` 并四舍五入。普通着原扣 20、28、60 分，吃子原扣 12、16、35 分。纯残局的这项扣分为零。炮暴露惩罚、重复将军回避、规则禁着与将杀计分保持独立。NNUE 和显式 `--weights` 仍使用原来的连续走炮过滤和节奏扣分。

经典评估同时开启 `rootHeuristics` 和置换表时，默认启用下面三项。CLI 的 `--opportunities 0`、`--conversion 0`、`--carry-pv 0` 可逐项关闭。NNUE 和显式权重不启用这三项。`--diagnostics lite` 或 `deep` 会输出 `strategy`。

- **进车、调马和兵卒突破**。从过滤后的合法非吃子着中，筛选落点不能被立即合法吃掉的着法。车进敌阵、马在敌阵调动还需新增对车马炮或将帅活动格的攻击。前进的兵卒可因过河、靠近中路或新增攻击入选，排除走到底线。`opportunities` 是本轮机会，`taken`、`retained`、`lost` 用同一起止格核对上一回合的机会。按最后发布主变的前两手推演，标记可能消失的 `atRisk`。被将时不生成战略候选。变成吃子、原棋子已移走或需要应将都会使原来的安静机会消失，不能直接计为漏招。
- **领先时的选择**。未被将、车马炮兵净子力和静态评估都领先至少 150 个引擎分时，标记 `ahead`。搜索分也达到 150 才按兑现价值安排优先级。`exchanges` 包括能被回吃的同类兑子和对车邀兑，要求保留后续进攻子力。`advances` 是安全的兵卒前进。`restrictions` 要求对方车马炮兵可安全到达的不同空格至少减少 3 格且减少至少四分之一，排除将军着。上述分值与教师的 cp 独立。
- **延续主变**。由每个串行对局独立持有 `GamePlan`，每色只存最近一次发布的计划。`linked` 表示局面、模式和实际两手历史吻合。只有对方确实按预测应着且续着仍在根候选内，才把第三手列为 `previousPv`。吃子清空可逆历史时需提供两手之前和一手之前的局面哈希。已取消、带额外禁着或没有完成任何一层的请求不写回。建议新局重置计划。切换进程或工作线程所属的引擎实例时可能失去计划。

首选仍排第一。已发布第 7 层后，单线程和动态分工的多线程才优先搜索原计划和最多一个战略候选。双线程普通局面最早第 8 层，根残局权重至少 8/16 时最早第 10 层。`pvPriority` 和 `focus` 记录最近一次深层调度，不能据此推断已搜完或最终采纳。排序不会增加根着分数，不删候选，不改变隔离复核的预算和发布条件。新的比较结果可以推翻计划。

比赛计划的 `search.persistent` 设为 `true` 时，每盘每色使用独立的常驻 `serve` 进程，同时保留置换表和计划。断点重启会从空缓存恢复。搭配 `search.recordPv` 才会将战略诊断写入 `learning.timeline[].strategy`。见[战略机会与换色赛报告](../../play/benchmarks/strategy-2026-12-13/report.md)和[逐手对照](../../play/benchmarks/strategy-2026-12-13/review.html)。

用 `scripts/learning/arena.mjs` 比赛时，可在计划里设置 `search.recordPv` 为 `true`，也可在单个选手的 `search` 中覆盖。每个搜索回合使用 `--diagnostics lite`，把已发布着法的主变存入 `learning.timeline[].pv`。隔离复核完成后取胜出分支的私有置换表，仍在等待时沿用上次已发布的主变。主变只包含可以恢复的合法前缀。比赛器在独立棋局上校验它，后续决策仍按实际局面重新搜索。

```powershell
python -B -X utf8 scripts/learning/arena_continuity.py --dir ./path/to/arena/games
```

可附加 `--grades <trace.json.gz>` 读取同一批对局的 Fairy-Stockfish 逐手评分和历史哈希。工具分别统计一至三回合后的续着、主动改招、对方变招和样本缺失。只有此前预测的每一步都与棋谱一致且当前确有选择时，才比较续着。详见[整盘测试与复算](../../play/benchmarks/continuity-2026-12-13/report.md)和[36 盘交互复盘](../../play/benchmarks/continuity-2026-12-13/review.html)。

#### 实战搜索预设

以下选项对单次 `search` 或常驻 `serve` 的单条请求生效，值为 `0` 或 `1`。CLI 默认全关，`CHESS_CPP_STABLE_ROOT=1` 启用整组策略，命令行参数可逐项覆盖。网页和 iOS 对弈沿用原有的整组预设。

| CLI 选项 | 比赛计划字段 | 控制的行为 |
|---|---|---|
| `--root-verification` | `rootVerification` | 迭代加深更换首选时，单独复搜原首选和新首选 |
| `--forward-pruning` | `forwardPruning` | 反向无望剪枝、razoring、浅层无望剪枝、晚着剪枝和静态搜索吃子筛选时机 |
| `--singular-extension` | `singularExtension` | 验证其他候选后，为明显优于其他着法的置换表候选延伸搜索 |
| `--root-heuristics` | `rootHeuristics` | 根节点的重复回避、走子节奏惩罚和经典评估的战略候选 |

**短预算守卫。** 整步用时低于 1000 ms 时，整组预设自动不启用根复核：独立复核使用临时置换表，在短预算里会占掉主迭代加深的一大块时间。`--root-verification 1` 显式指定、`--fixed-depth`、`--profile` 和 `--diagnostics` 请求不受守卫影响，方便定深、诊断与回归测试复现原行为。预算达到 1000 ms 时沿用原有复核策略。守卫同时作用于 CLI、常驻 `serve` 和 iOS 原生调用。

用同一局面、历史、模型、线程数与用时对照。下例单独开启前向剪枝。比赛计划的 `search` 可设置共享布尔值，`players.a.search` 和 `players.b.search` 可按引擎覆盖，换色后仍跟随同一引擎。带 `--profile` 时，`root_rechecks` 统计尝试复核首选变化的次数，`root_recheck_nodes` 统计这些复核实际访问的节点，包含超时前已完成的工作。总节点数 `nodes` 已包含复核节点。

```powershell
$engine = ".\modules\xiangqi-engine\build\release\chess-cpp.exe"
$model = ".\modules\xiangqi-engine\models\xiangqi-v3.nnue"
& $engine search start red 64 5000 1 --nnue $model --root-verification 0 --forward-pruning 1 --singular-extension 0 --root-heuristics 0
```

单线程命令 `chess-cpp search start red 6 60000 1 --profile` 可用来检查排序收益。`first_move_cutoffs / beta_cutoffs` 是主搜索中由第一步可走着法触发的 beta 截断占比。`multi_move_lists` 统计根节点以下有多个候选的列表，包含静态搜索，其中执行完整排序的次数记为 `sorted_lists`。`mate_distance_cutoffs` 单独记录因杀棋距离超出当前搜索窗口而截断的次数。

`legal_move_queries` 是搜索查询“行棋方是否还有合法着”的总次数，`legal_move_cache_hits` 是直接复用盘面结果的次数。可能涉及长将或长捉时，引擎按本分支的历史重新判断，这些查询计入 `legal_move_history_checks`。

## NNUE 实验评估

普通搜索默认使用手工评估。第四版候选 `models/xiangqi-v4.nnue` 沿用 v3 的输入权重，用对称局面校准输出层。在仓库根目录的 PowerShell 中可以给两种评估相同的 1 秒搜索预算。

```powershell
$engine = ".\modules\xiangqi-engine\build\release\chess-cpp.exe"
$model = ".\modules\xiangqi-engine\models\xiangqi-v4.nnue"
& $engine search start red 32 1000 1
& $engine search start red 32 1000 1 --nnue $model
```

网页 C++ 服务在启动时读取 `CHESS_CPP_NNUE` 模型路径，`GET /health` 返回评估类型 `evaluator` 和所用文件名 `model`。需要在另一端口同时运行实验服务时，可设置 `CHESS_CPP_PORT`，网页通过 `EXPO_PUBLIC_CHESS_CPP_URL` 选择该地址。iOS 安装 Pods 时设置 `XQ_EXPERIMENTAL_NNUE=4` 会打包第四版权重，也可用版本号 1 至 3 选择旧版。引擎在首次普通搜索时加载模型，后续请求共用。

特征编码、重训方法和评测结果见 [NNUE 实验记录](../../docs/xiangqi-nnue.md)。

## iOS

Expo 自动链接本地模块。iOS 安装包内运行搜索，自动线程数为 1，可手动选 2。残局图在后台队列中跨步保留，进入后台会取消搜索并清理图缓存。Expo Go 和当前 Android 版本使用 JavaScript 搜索。

在 Expo/EAS 账户下从应用根目录构建：

```sh
npx eas-cli@latest build --platform ios --profile simulator
npx eas-cli@latest build --platform ios --profile preview
```

模拟器包在 Mac 的 iOS 模拟器中运行。preview 是含 JS bundle 的独立内测包，真机安装需要 Apple 签名和已登记设备。首次绑定 EAS 项目时确认应用标识 `com.chessgames.xiangqi` 与 Apple 团队匹配。C++ 或桥接变动后重新构建安装包。

真机验收：关闭网络后开局，确认 AI 上一步标为 C++；搜索时悔棋、切到后台再返回；连续走四子残局，确认距离、缓存命中和内存占用。桌面回归中的单马对士用例从 34 手递减至终局。

## Pikafish 离线引擎（仅内部使用）

`pikafish/` 是 [Pikafish](https://github.com/official-pikafish/Pikafish) 源码的裁剪副本（GPLv3，许可见 `pikafish/Copying.txt`），与自研引擎一起编进同一个静态 framework，**仅用于内部/不上架构建**。删除了 `main.cpp` 与 `universal/` 入口，改为通过 `Stockfish::Engine` 类 API 直接调用，不启动子进程、不走 UCI 协议、不联网。

### 首次准备

NNUE 网络**不随包**（约 47.98 MiB）。通过 iTunes/Finder 文件共享或「文件」App，把与源码匹配的 `pikafish.nnue`（50,308,806 字节，sha256 前缀 `071aefc0`）放入本 App 的 `Documents` 目录。`app.json` 已开启 `UIFileSharingEnabled` 与 `LSSupportsOpeningDocumentsInPlace`。桥接把网络路径作为 `Engine` 构造参数（等价 argv0），使 `binaryDirectory` 指向 Documents，构造时 `get_default_network()` 就直接加载并常驻；随后调 `verify_network()` 确认，加载失败会抛异常而不是 `exit()` 杀掉 App。这条路径避免了额外一次 61 MiB 的网络拷贝。之后全程离线。

### 使用

在「AI 引擎」里给红/黑任一方选 `Pikafish`。`XQPikafishBridge` 复用 `begin/cancel/search` 契约的并行版本（`pikafishBegin/pikafishCancel/searchPikafish`），与自研桥共用串行队列。输入十六进制 10×9 棋盘转成 UCCI FEN，输出 `bestmove e2c0` 转成 4 位 `fxfytxty`。

### 与自研引擎的口径差异

- 规则时限：Pikafish 120 半回合判和、本项目 60，桥接把 `quietPlies` 乘 2 传入 FEN 的 rule60（上限 119）。
- 评分：返回 Pikafish 内部单位，**与本项目 score 不可比**，仅作相对显示；`timing.path` 仍记为 `cpp` 以复用现有 UI 逻辑。
- 不支持 `banned`、`reversible`、`history` 禁令与 `hintDepth` 定深提示；`blindTest` 会报错。对手回合思考（ponder）也不对 Pikafish 启用。
- 资源限制：`Threads=1`、`Hash=8 MiB`，NNUE 常驻约 61 MiB。

### 构建与验证状态

Xcode 编译参数在 `XiangqiEngine.podspec`：`PIKAFISH_NO_SHM=1`（沙盒内不走 POSIX 共享内存，走本地内存回退）、`USE_NEON=8`、`IS_64BIT=1`；**不定义 `USE_NEON_DOTPROD`**，以保留 iOS 16.4 部署目标下 A11 设备的兼容性。C++17、`-O3`、编译与链接均 `-flto`。

本机为 Windows 且无 Xcode，`arm64-apple-ios` 静态库与真机 nps 尚未实测，需在 EAS Build / Mac 上完成。已在本机验证：`npx tsc --noEmit` 与 `npx expo lint` 通过；改动过的 Pikafish 源码与桥接所用 C++ API 经 `g++ -std=c++17 -fsyntax-only` 检查通过；FEN 往返转换与 `bestmove` 映射经 `pikafish.exe` 实测（案例局面 `000c00000/…/000450000` 往返一致，Pikafish `bestmove f7d6` → 项目 `5233`，在 `chess-cpp legal` 的合法着法表内）。
