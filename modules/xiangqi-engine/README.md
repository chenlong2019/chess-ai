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

四子残局协议测试还需要 Python 3。网页使用 8787 服务。环境变量 `CHESS_CPP_EXE` 可以覆盖默认可执行文件。

Windows 上切换已有构建的工具链时，先保留原构建目录，用空的 `build/release` 配置。使用 MinGW-w64 和 Ninja 构建 x64 版本时，可在 64 位工具链的终端运行以下命令。`g++ -dumpmachine` 应显示 `x86_64-w64-mingw32`。

```sh
cmake -S modules/xiangqi-engine -B modules/xiangqi-engine/build/release -G Ninja -DCMAKE_CXX_COMPILER=g++ -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXE_LINKER_FLAGS=-static
npm run engine:build
npm run engine:test
```

### 评估性能基准

在仓库根目录运行。基准读取 24 个固定局面，枚举每个局面的一步合法后继，每轮共评估 778 个局面。最后一个参数可选，传入模型路径会额外测量 NNUE 累加器重建、已备好累加器的推理，以及走子、增量评估和撤销。

```powershell
cmake --build modules/xiangqi-engine/build/release --config Release --target eval-bench
./modules/xiangqi-engine/build/release/eval-bench modules/xiangqi-engine/tests/js-positions.tsv 200 modules/xiangqi-engine/models/xiangqi-v3.nnue
```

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

- **节点。** `mainSearch` 统计以正剩余深度进入的访问，`qsearch` 统计以零或负深度进入的访问，包含提早返回的节点。两者之和等于搜索返回的节点数。CLI 直接解出的少子残局用 `graphPositions` 单列。根着调用不重复计入节点。每轮的 `nodesDelta` 包含未完成轮实际花掉的节点。隔离根着复核的子树计入协调线程以及全局总数。
- **重搜。** LMR 的恢复深度重搜与 PVS 的全窗口重搜分别在调用处计算子树节点差。若先降深再重搜，随后又进入全窗口，`lmrToPvsResearch` 记录这次交互。子树可在更深处再次触发机制，机制成本是包含后代的工作量，相加可能重复。判定机制收益需用相同局面、深度或预算，对比启用和关闭机制的版本。
- **排序。** 首着截断率的分母是发生截断的主搜索节点。首着成功率的分母是至少搜完一着的主搜索节点。Deep 的原始排序排名从 1 开始。PV 是已发布根着和可从当前代置换表还原、符合规则键且合法的精确界续着前缀。历史程序只导出首着，完整 PV 可在新程序的 Lite 与 Deep 之间核对。
- **对照。** `--pvs`、`--lmr`、`--tt`、`--nmp` 均接受 0 或 1，默认开启。关闭 PVS 时，后续着使用父窗口，启用的 LMR 仍独立降深并按需恢复。精确节点预算 `--nodes N` 使用单线程并包含根着复核。固定深度与固定时间均支持多线程。正式速度比较使用无诊断版本，Lite 开销另做配对测量。
- **浅层剪枝。** Deep 记录 futility、反向 futility 实际剪枝以及 razoring 尝试和截断时的分布。剩余深度按 0、1、2、3、≥4 分桶。静态分与窗口的距离按 <128、128–255、256–383、384–511、512–767、768–1023、≥1024 引擎分分桶。`AlphaGap` 为 alpha 减静态分，`BetaGap` 为静态分减 beta。

报告的 `seldepth` 取所有工作线程和隔离根着复核到达的最大 ply。`rootCalls` 包含隔离复核中的候选调用，Deep 的 `workers[].roots` 保留外层迭代的逐着明细。搜索窗口能直接区分宽窗和窄窗，当前引擎没有传递 Cut / All 的预期节点类型。TT 截断数和 NMP 截断数均可直接观测，净节省的节点要从开关对照求得。

[B0 基准、决策质量与复算数据](../../play/benchmarks/search-diagnostics-b0-2026-12-11/report.md)

#### 实战搜索预设

以下选项对单次 `search` 或常驻 `serve` 的单条请求生效，值为 `0` 或 `1`。CLI 默认全关，`CHESS_CPP_STABLE_ROOT=1` 启用整组策略，命令行参数可逐项覆盖。网页和 iOS 对弈沿用原有的整组预设。

| CLI 选项 | 比赛计划字段 | 控制的行为 |
|---|---|---|
| `--root-verification` | `rootVerification` | 迭代加深更换首选时，单独复搜原首选和新首选 |
| `--forward-pruning` | `forwardPruning` | 反向无望剪枝、razoring、浅层无望剪枝及晚着剪枝 |
| `--singular-extension` | `singularExtension` | 验证其他候选后，为明显优于其他着法的置换表候选延伸搜索 |
| `--root-heuristics` | `rootHeuristics` | 根节点的重复回避和走子节奏惩罚 |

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
