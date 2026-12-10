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

### 搜索开关对照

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

项目提供两版量化网络。第二版 `models/xiangqi-v2.nnue` 从第一版继续训练，使用更深的 Fairy-Stockfish 14 LB 标签和更多独立开局来源。普通搜索默认使用手工评估。在仓库根目录的 PowerShell 中可以对同一局面比较手工与 NNUE 评估。

```powershell
$engine = ".\modules\xiangqi-engine\build\release\chess-cpp.exe"
$model = ".\modules\xiangqi-engine\models\xiangqi-v2.nnue"
& $engine search start red 32 5000 1
& $engine search start red 32 5000 1 --nnue $model
```

网页 C++ 服务在启动时读取 `CHESS_CPP_NNUE` 模型路径，`GET /health` 返回评估类型 `evaluator` 和所用文件名 `model`。需要在另一端口同时运行实验服务时，可设置 `CHESS_CPP_PORT`，网页通过 `EXPO_PUBLIC_CHESS_CPP_URL` 选择该地址。iOS 安装 Pods 时设置 `XQ_EXPERIMENTAL_NNUE=2` 会打包第二版权重，设为 `1` 会打包第一版。引擎在首次普通搜索时加载模型，后续请求共用。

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
