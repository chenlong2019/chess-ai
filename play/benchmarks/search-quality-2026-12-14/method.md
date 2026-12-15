# 等时搜索实验的样本、判定和复算

[返回实验结果](report.md) · [引擎开关](../../../modules/xiangqi-engine/README.md#威胁排序将军循环与近分复核) · [服务试用](../../../docs/cpp-service.md#试用搜索改动)

## 什么算一次有效比较

本阶段只统计已完成的单题测试和 [216 个完整换色对](stage.json.gz)。归档 `games` 存放 432 盘配对棋局，`unpaired` 另存两盘单局。正式版专项比赛及 325 题补充组的搜索、逐着评分和比赛均未启动。补充组已验证取样和历史。文末另列完整实验的运行方法。

同一局面的两次搜索使用相同的根盘面、轮走方、最后一次吃子后的完整历史、预算和线程数。除原程序兼容性检查外，两个版本使用同一份可执行文件。`standard` 是本次改动的起点，已包含[上一轮减少往返将军的改动](../check-loops-2026-12-14/report.md)。`quality` 同时打开三个实验开关。两个版本均关闭[自适应复核预算](../decision-time-2026-12-14/report.md)。

- **单题搜索**每着启动新进程，经典评估，使用稳定根搜索，关闭根残局图与兑换探测。定深到第 8 层。定节点和限时组最多 32 层，分别给 1,048,576 个节点和 1,000 ms。已找到确定结果时允许提前结束。`completedDepth` 是实际采用结果的层数。只算完一方的独立复核不能替换上一层结果。
- **限时组**分无诊断单线程、无诊断双线程、单线程 Lite 和单线程五组开关对照。每题两轮，第一轮轮换各组的顺序，第二轮反转，同题固定在同一处理器或同一对处理器。不同组的诊断成本、机器负载和线程调度可能不同，只在同批里作比较。节点上限实验不依赖墙钟时间。
- **实战**每个起点交换红黑各走一盘。每方一个常驻 C++ 引擎进程，保留同一盘内的置换表，单线程，每步 1,000 ms，无云库，打开根残局图和兑换探测。唯一合法着直接走。以项目的将死、困毙、禁止着、三次重复、连续 60 个半回合未吃子和无进攻子力规则判定。到 1,024 个半回合仍未结束则单列，并剔除该起点的两盘。两套引擎用相同的[对弈程序](../../../scripts/learning/arena.mjs)。
- **统计**每题先平均两轮，实战先对每个起点的两盘得分取均值，胜 1、和 0.5、负 0。按题或起点有放回抽样 20,000 次取 95% 百分位区间。注明“按来源棋局”的专项结果先对同一来源的题取均值。实战另用换色对的得分相对 0.5 的差作双侧精确符号翻转检验。多组结果未校正多重比较，不把相互关联的题集或实验批次当作独立赛果合并。区间不包括机器变化、引擎评估偏差等系统误差。

## 棋谱和样本

真实棋谱来自 Yu-Han Tseng 和 Bo-Nian Chen（2026）的 [Chinese Chess Practical Dataset](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset)，版本 `368a47a947773dd8692c026e286dd19b6277b993`，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。本项目把棋谱转成坐标串，按规则回放，提取盘面、历史与合法着，并补充搜索和比赛记录。归档保留来源路径、棋谱哈希和局面前缀。原始 ZIP 的 SHA-256 为 `f296f320aee4cc1cf1bf7f580dd5c3037e4b6aa261e736c9182d5ceb5a839fa2`。

1. [常规组](positions.json.gz)从全國賽對局譜、各地杯賽、世界盃三个目录按开中残局和轮走方分成 18 组。车、马、炮合计不足 6 枚为残局，其他局面中已走不超过 14 个半回合为开局。每组取 68 盘不同棋谱，以种子 `2026121402` 打乱后，20 盘用于换色赛，24 盘用于单题验证，余下 24 盘用于开发。选样时避开先前收集的棋谱和已登记局面，排除可逆历史已有重复、连续未吃子达到 44 个半回合及不足两种着法的局面。各题的根与全部一步后继按左右镜像、旋转换色交叉去重。归档 SHA-256 为 `41f759ba5bda5caa0e615af1b641624922d88b963af39704a54b2701ed788b66`。792 个正式起点可逐一核对原始文件、棋局编号和坐标。判定是否保留降深用的是下述专项组的反例。
2. [专项组](../check-loops-2026-12-14/checks.json.gz)沿用项目棋谱和自对弈的 80 盘棋、128 个决策点。原记录里暂停后确实又走了旧将法，因此适合复查已知问题。这批题参与过开发。每盘第一个入选位置用于专项换色赛。
3. [三将停手补充组](pause-positions.json.gz)从公开数据的“大師對局”目录重新筛选，排除本轮常规组、换色赛和开发组的来源棋局。完整棋局按坐标串及其左右镜像去重。只看待决策时的历史，要求三次不吃子将军、应将均未反将、随后双方各走一步非将军着，全段未吃子。最后两次将军和应将能按原坐标重演四步闭环，四步均需通过项目棋规，起点另有合法选择。每盘取第一个符合条件且后续仍有走法记录的局面。按 `SHA-256("pause-v1-" + id)` 排序，去掉与既有两组、换色起点和本组相同或对称的根局面，最多 360 题。既不按下一着筛选，也不按比分筛选。只检验 `cycleSearch`。

补充组原始目录有 53,685 个 PGN 文件，111 个无法解析，排除重复和已有来源棋谱 27,085 个，对其余 26,489 盘按项目规则筛选。350 盘符合条件，按局面去重后 325 题全部纳入，其中中局 194 题，残局 131 题。样本 SHA-256 为 `a4c98ea7e8ab2c8fd21871a762afb0fae07a4d4fbe4f4d06f062b2a41bf3ccb3`。这个样本要求暂停后的四步循环可以合法重演，因此同样不能代表普通对局中的发生率。

### 将军的几种计数

- 一步指一方的一着。四步闭环要求一方连续两次将军，对方两次应将后棋盘和轮走方恢复原样。实战的严格重启还要求双方各停一手后完整重演同一串四步，全段无吃子。
- 三将后再将要求上述三将与停手的条件成立，当前又不吃子地将军。重走还要求起点和终点与前三次将军中的一次相同。128 题的“旧将法”单独统计，指原棋谱实际重启的那一着。实战只数开赛后完整发生的片段，另报专项起点第一手及前四步。
- `closedCheckLoopNodes` 对触发引擎闭环判定的子树计访问量。一条路径嵌套多次时只累计最外层。它既可能计入对手发起的闭环，也可能借助根历史识别刚开始搜索时的循环。
- [覆盖统计](trace.py)用临时构建离线重放 2,240 次单线程 Lite 搜索。按主搜索和各次独立复核分别还原停止点，检查每层节点差、采用结果、复核状态、两着深度与分数、主变和计数器。排除空着子树，只对本次搜索内完整出现的四步闭环计数，按沿途最早的闭环分类。去重使用棋盘与轮走方的 64 位哈希，会合并不同历史，也有极小的碰撞可能。“闭环外”要求至少有一条未进入闭环的路径到达。这个口径与引擎计数各自独立。

## 如何比较选着质量

**常规组**用 [Fairy-Stockfish 14.0.1 XQ BMI2](https://github.com/fairy-stockfish/Fairy-Stockfish/releases/tag/fairy_sf_14_0_1_xq)，内嵌 `xiangqi-83f16c17fe26.nnue`，单线程，4 MiB 置换表。自由搜索每题 8,388,608 节点，不限首着。出现分歧时，从同一父局面和可逆历史新启进程，用 `searchmoves` 限定一着，分别给 2,097,152 和 8,388,608 节点。仅取节点上限内最后完成的精确主变，排除最终首着不匹配、重复历史冲突或超出未吃子上限的结果。详见[评分程序](../decision-quality-2026-12-13/measure.py)。

**含循环历史的题**用本引擎原有策略保留实际历史。由于棋规可能不同，不用外部引擎替代长将判定。逐着评分时禁走其他根着，分别给 4,194,304 和 16,777,216 节点。仅剩一个候选会关闭根循环启发式，逐着结果与允许自由选着的搜索可以不同。专项还给两个版本各 16,777,216 节点做自由搜索，保留分歧。只用两版相同的主变前缀衡量覆盖，最多十个半回合。

专项组另做一次独立的替代着选择。先禁走重将，用 4,194,304 节点选一个替代着，它可以是另一种将军。再让这两着分别接受上述两档复核。两档均同向相差至少 50 分的单列，杀分另列。50 分只是事后描述用的幅度，不是引擎剪枝阈值。该方法只提供一个替代着，没有穷举所有选择。补充组的评分程序沿用这一设计。

**短杀题**取 CCPD 中局、殘局和殺局_殺法_練習題三个目录的起始 FEN，按棋盘镜像与旋转换色去重，排除其他测试与开发组已用根局面。1,964 个候选中有一个缺少将，剩余局面用[限深穷举](short_wins.cpp)筛出 40 道有选择的必胜题。每题从空历史开始。七个半回合内不可能三次到达同一棋盘和轮走方，也不可能触发 60 步规则。每个根着分别求 1、3、5、7 个半回合以内的最短胜距。结果仅限这一范围，其他着法可能可以更慢地赢。`quality2` 只保存未合入原型的观测，正式版可复算 `standard` 和 `quality`。原型在首次排序把低优先级吃子将军中至多有两种应着的着法提高到 2 分，保留原有高优先级着法。

**读分**时取起点行棋方视角。独立引擎的 cp、本引擎的普通分、杀分及对局得分率分开报告。分差按实验减原版计算，首着相同计零。若某题任一轮的两着不同且有杀分或无可用分数，整题退出普通分均值。本引擎绝对值达到 997,903 的得分归入杀分。评分是指定预算下的估计，不能直接换算为等级分。前缀命中要求从根起每一步都与参考变化吻合，主搜索和独立复核均可贡献。参考线太短时该题退出相应层数的分母。到达节点不代表已算清变化。

## 程序与复算

本机 Windows x64、Core i9-13900HX、MinGW GCC 16.2 Release、Node 24.9、Python 3.11。使用项目工作区的构建，当前 Git 提交单独检出不能还原所有未提交改动。下列为 SHA-256。

| 用途 | 程序摘要 |
|---|---|
| 改动前 | `0421c9ceb5792a7d0ac71e30d7050442a9fc20eaaba54fa8ecb7b0a5d483f91d` |
| 本次正式对照 | `3d4304025e3dbef3a90b6081c2110b19ee17dd45481a5340bd1532027819a909` |
| 已弃用降深先导版 | `2508bb48195badaa4fadf3da171331755367c722696e4a1bac868adaa24322f7` |
| 独立评分 | `3e95f29fc5ce4d8f7fb3df433bc8323f4ff0386cfa1bd8195316e7db35d3d503` |

### 复算已存数据

在项目根目录执行以下命令，不依赖实验时的二进制。Python 请保留断言。脚本复用仓库中已有的统计、棋规、记谱与数据读取代码。

```powershell
$r = 'play/benchmarks/search-quality-2026-12-14'
python -B -X utf8 "$r/audit.py"
python -B -X utf8 "$r/pauses.py"
python -B -X utf8 "$r/short_wins.py"
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$r/replay.mjs"
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$r/examples.mjs"
```

另有原始棋谱 ZIP 时，可用前两项来源检查回溯棋谱。后续命令可重验短杀及已弃用的降深试验，项目代码保持原样。

```powershell
$engine = 'modules/xiangqi-engine/build/release/chess-cpp.exe'
$archive = "$env:TEMP/CCPD-368a47a-theme.zip"
python -B -X utf8 "$r/audit.py" --source $archive --engine $engine
python -B -X utf8 "$r/pauses.py" --source $archive --engine $engine
g++ -O3 -std=c++17 -I modules/xiangqi-engine/src "$r/short_wins.cpp" modules/xiangqi-engine/src/position.cpp -o "$env:TEMP/short-wins.exe"
python -B -X utf8 "$r/short_wins.py" --oracle "$env:TEMP/short-wins.exe" --engine $engine
python -B -X utf8 "$r/scouts.py" --recheck --jobs 2
```

### 从头重新测量

先准备 x64 编译器、CMake、Ninja 与上面的独立评分程序。每次使用新的输出目录。处理器掩码对应实验机器，其他机器按拓扑调整，或省去 `--masks`。运行时间取决于硬件。限时结果会随负载改变。原程序仅用于兼容性和速度对照。

```powershell
npm run engine:build
$r = 'play/benchmarks/search-quality-2026-12-14'
$b = 'modules/xiangqi-engine/build'
$engine = "$b/release/chess-cpp.exe"
$teacher = "$env:TEMP/fairy-stockfish-14.0.1-xq-bmi2.exe"
$out = "$b/quality-repeat-$(Get-Date -Format yyyyMMdd-HHmmss)"
$single = '1,4,16,64,256,1024,4096,16384,65536,131072,262144,524288'
$dual = '5,80,1280,20480,196608,786432,3145728,12582912,50331648,201326592,805306368,3221225472'
foreach ($t in 'checks-depth','hold-depth','checks-nodes','hold-nodes','bounds') {
    python -B -X utf8 "$r/study.py" $t $engine $out --jobs 4
    if ($LASTEXITCODE) { throw "Search failed for $t" }
}
if ($oldEngine) {
    python -B -X utf8 "$r/study.py" parity $engine $out --baseline $oldEngine --jobs 12
    python -B -X utf8 "$r/study.py" speed $engine $out --baseline $oldEngine --jobs 12 --masks $single
}
foreach ($t in 'hold-off','checks-off','hold-lite','checks-lite','hold-dual','checks-dual','hold-separate','checks-separate','pauses') {
    $masks = if ($t.EndsWith('-dual')) { $dual } else { $single }
    python -B -X utf8 "$r/study.py" $t $engine $out --jobs 12 --masks $masks
    if ($LASTEXITCODE) { throw "Search failed for $t" }
}
python -B -X utf8 "$r/score.py" free $teacher $out --jobs 14
python -B -X utf8 "$r/score.py" reference $engine $out --jobs 4
python -B -X utf8 "$r/score.py" grades $teacher $out --jobs 14
python -B -X utf8 "$r/score.py" lines $engine $out --jobs 12
python -B -X utf8 "$r/score.py" alternatives $engine $out --jobs 12
python -B -X utf8 "$r/pauses.py" $out --grade --engine $engine --jobs 12
python -B -X utf8 "$r/trace.py" $out --jobs 12 --resume
foreach ($t in 'play','play-checks','play-pauses') {
    python -B -X utf8 "$r/study.py" $t $engine $out --jobs 12
    if ($LASTEXITCODE) { throw "Games failed for $t" }
}
python -B -X utf8 "$r/audit.py" $out
python -B -X utf8 "$r/pauses.py" $out
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$r/replay.mjs" $out
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$r/replay.mjs" $out pauses
```

另建目录复测时，缺少旧版可执行文件可省去 `parity` 和 `speed`。随报告提供的归档必须包含这两项。`grade`、`trace` 和对局可以在同一批输入下续跑。若重测了限时决策，相关评分和覆盖也必须重新生成。
