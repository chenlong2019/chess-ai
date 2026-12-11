# 中国象棋 NNUE 评估

本版替换普通搜索中的静态评估。输入为 14 种棋子在 90 个格子上的位置和一位行棋方标记，隐藏层宽 128。训练目标是教师的红方视角分数。已有子力与位置表评分作为基础分，网络学习剩余差值。搜索仍负责应将、战术、长将长捉和 60 手裁决。

## 第五轮实验：用 1 秒实战分歧训练 v4

2026 年 12 月 11 日的实验保留了每步 1 秒的预算。两种候选的静态评分更接近独立参考引擎，72 个新局面的限时选着仍未达到替换默认手工评估的标准。

### 实际选着

从世界锦标赛和银荔杯各选 36 盘，每盘取一个局面。开、中、残各 24 个，红黑各半。四种配置使用同一个 Windows x64 引擎、实战搜索选项、单线程、冷启动和可逆历史，轮换测试顺序。四者中位用时均为 1,003 毫秒，中位深度均为 10 层。Fairy-Stockfish 14.0.1 XQ 启用象棋网络，从同一父局为不同候选着各搜索 131,072 节点。下表是**行棋方所选着法**的平均裁判分差，正数有利于左侧版本。相同着法计零，全部 72 局均可进入比较。95% 区间通过按阶段分层、以棋局为单位的 10,000 次配对重抽样计算。

| 比较 | 较好 / 同分 / 较差 | 同着 | 平均分差（cp） | 95% 区间（cp） |
| --- | ---: | ---: | ---: | ---: |
| 只调输出层 对 v4 | 10 / 52 / 10 | 52 | +6.35 | [−1.63, +16.01] |
| 同时调隐藏层 对 v4 | 7 / 49 / 16 | 49 | +2.93 | [−3.90, +11.04] |
| 只调输出层 对手工 | 19 / 32 / 21 | 31 | −2.86 | [−10.42, +4.53] |
| 同时调隐藏层 对手工 | 17 / 32 / 23 | 31 | −6.28 | [−14.24, +1.11] |
| v4 对手工 | 17 / 31 / 24 | 29 | −9.21 | [−18.68, −0.53] |
| 同时调隐藏层 对只调输出层 | 10 / 47 / 15 | 47 | −3.42 | [−11.43, +3.57] |

按预定规则，仅对主候选（同时调隐藏层版）与两个基线的分歧加深到每着 524,288 节点。相对 v4 为 **+4.72 cp**，95% 区间为 **[−1.74, +12.50]**，较好 / 同分 / 较差为 **10 / 49 / 13**。相对手工评估为 **−1.58 cp**，区间为 **[−8.97, +5.10]**，较好 / 同分 / 较差为 **19 / 33 / 20**。加深后主候选相对手工的均值仍为负。两个裁判预算下，所有分歧均得到可用的普通分，同着计零，72 个局面全部纳入。

### 训练与回归

以固定版本的 CCPD 实战谱为来源，排除 789 份曾用棋谱及 53,180 个旧局面对称类。冻结 480 盘训练候选、72 盘开发候选、72 盘盲测。训练用全国个人赛和全国团体赛，开发用五羊杯和象甲联赛。三组的原谱、赛事族、父局及其所有合法子局的对称类均无交集。训练前 255 盘产生 160 处分歧，开发前 55 盘产生 33 处分歧，其中一处含杀棋分，留下 32 对普通分。两臂共用标签、原始 v4、四种对称视图和批次顺序。两臂都固定少子残局输出层，只有第二臂更新共享的棋子特征和隐藏层偏置。[CCPD 原谱版本，Yu-Han Tseng、Bo-Nian Chen](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset/tree/368a47a947773dd8692c026e286dd19b6277b993) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

| 评估 | 训练集两着分差误差（160 局） | 开发集两着分差误差（32 局） | 开发集静态选着损失（32 局） | 旧 180 局静态误差 |
| --- | ---: | ---: | ---: | ---: |
| 手工 | 74.78 | 52.56 | 6.22 | 158.28 |
| v4 | 70.19 | 61.47 | 14.88 | 116.90 |
| 只调输出层 | 64.31 | 56.09 | 14.81 | 112.45 |
| 同时调隐藏层 | 32.49 | 49.50 | 14.47 | 113.41 |

单位均为 cp，越低越好。分差误差衡量两着预测差与教师分差的平均绝对偏差。静态选着损失衡量按静态分挑选后，比同局两个候选中较好的一着平均丢了多少分，预测同分时两着均摊。预定规则按开发集分差误差选择，两臂都选中第 8 轮，同时调隐藏层的一版成为加深复核的主候选。它在训练集上的分差误差下降 37.70 cp，在开发集上下降 11.97 cp，但开发集选着损失只下降 0.41 cp。

只调输出层的一版通过了飞将牵制和车炮战术回归。更新隐藏层的一版通过了车炮回归，在第 102 手飞将牵制题的第 12 层误走 D9–H9，自评 0 分。独立的 524,288 节点复核在该着上报红方负杀，24 个半回合后以困毙结束。v4 在同一位置走 D9–D4，教师评为 0 cp。训练和开发的 384 个候选子局都未触发少子残局输出层。更新共享棋子特征时，即使固定残局输出系数，也会改变这种残局的评分。两个候选的盲测区间都跨零，继续以手工评估作为正式对弈默认值。

### 复核本轮结果

实验包内含两份候选权重、冻结输入、逐着搜索记录和两档裁判结果。在新检出中，可将文件解压到 `play/learning/nnue-v5/` 后从仓库根目录运行下方命令。战术验收会报告同时调隐藏层版的已知失败并返回非零状态。[本轮实验包](nnue-v5-experiment.zip)

两份实验模型位于本地 `play/learning/nnue-v5/training/`。只调输出层权重 SHA-256 为 `f93d5dee1143f4d086ab34a132f6a7f5447f329c1374965f764bbaf3a3d3545c`，同时调隐藏层权重为 `551f7159f22213a386d659519a1bb141c5d1c42b97a2d2c34360b3811eef13e2`。用已冻结的标签重跑以下命令，可逐字节重现两个模型。重新运行限时搜索可能选到不同的着法，原始走法都已保存在 `blind/search/`。

```powershell
$exp = "play/learning/nnue-v5"
$eng = "modules/xiangqi-engine/build/nnue-eval-check/chess-cpp.exe"
python -B scripts/learning/nnue_short_train.py --engine $eng --train "$exp/labels/train.jsonl" --dev "$exp/labels/dev.jsonl" --out "$exp/reproduction"
python -B scripts/learning/nnue_short_regressions.py --engine $eng --training "$exp/reproduction/training.json" --out "$exp/reproduction/regressions.json"
```

盲测位置、标签、筛选计数、逐着复核以及权重都保存在同一实验目录。`data/manifest.json` 记录源棋谱、交叉排除和指纹，`labels/report.json` 记录分歧样本，`training/training.json` 记录训练与选择，`blind/judge-report.json` 和 `blind/confirm-report.json` 分别对应两档裁判预算。`regressions.json` 记录 180 局回归和战术测试。[预先固定的训练与验收规则](../scripts/learning/nnue_short_protocol.json)

## 第四版候选与每步 1 秒的验证

v4 在 180 份独立实战棋谱上的平均绝对误差比 v3 低 2.55%。两版按每步 1 秒实际选着时，v4 的平均裁判分略低。正式对局继续默认使用手工评估，v4 供显式加载和后续实验。

| 实战静态评分，红方视角 | 局面数 | v3 平均绝对误差（cp） | v4 平均绝对误差（cp） |
| --- | ---: | ---: | ---: |
| 开局 | 60 | 48.00 | 43.95 |
| 中局 | 60 | 145.43 | 142.92 |
| 残局 | 60 | 166.43 | 163.83 |
| 总计 | 180 | 119.96 | 116.90 |

每份棋谱取一个局面，各阶段红黑行棋方各半。数据来自 Yu-Han Tseng 和 Bo-Nian Chen 的 CCPD 实战谱（CC BY 4.0），抽样范围是此前筛到含防守题材的对局。按来源、整盘着法及局面的镜像与换色排除了既有训练样本。参考引擎为 Fairy-Stockfish 14.0.1 XQ，启用内置象棋网络，单线程每局 65,536 节点，保留可逆历史，取与最终首选吻合的普通分。180 个局面中，96 个误差下降，83 个上升，1 个持平。文件记录了每个原谱路径、盘面、行棋方和三个红方视角分数。[逐局数据](nnue-v4-holdout.jsonl) · [原始棋谱版本](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset/tree/368a47a947773dd8692c026e286dd19b6277b993) · [授权](https://creativecommons.org/licenses/by/4.0/)

限时选着从同一批预选棋谱按另一固定哈希顺序选 48 题，开中残各 16。三种评估使用同一 Windows x64 程序、实战搜索设置、单线程和 1,000 毫秒预算，每题冷启动。v3 和 v4 逐题交替先后顺序，双方的中位搜索耗时均为 1,004 毫秒、深度均为 10 层。两版 36 题同着，另外 12 题交给同一教师从同一父局分别限定候选着评分。每着 131,072 节点时，v4 有 6 着更好、6 着更差，全组平均比 v3 低 2.19 cp，比手工评估低 7.42 cp。将 v4 与 v3 的 12 处分歧加深到 524,288 节点，两处优劣反转，全组平均仍低 3.21 cp。这里比较的是走法分差，未测整盘胜率。

**训练方法。** 取 v3 原训练集的 694 个候选子局与 5,486 个回放局面。每局生成原盘、左右镜像、旋转换色及二者组合，将 v3 的实战静评分统一到同一方后取平均，再用该目标重新拟合 128 个输出权重与偏置。新文件使用 `XQNNUE3` 格式，比 v3 增加一个 260 字节的输出层。双方车、马、炮、兵卒合计至多 3 枚时选用原 v3 输出，其余局面选用新输出，每次估值计算一次点积。这样保留了原本能防住的第 12 层飞将牵制变化。

在仓库根目录，用冻结的 v3 训练文件和支持 `--search-score` 的新构建复现权重。导出的 SHA-256 为 `b98b389c4b7dc56c065aaed5473091f5b4e33242f0ed87e35c8041da7fa9167a`。

```powershell
$engine = ".\modules\xiangqi-engine\build\release\chess-cpp.exe"
python -B scripts/learning/nnue_distill_symmetry.py --engine $engine --output play/learning/nnue-v4/reproduction.nnue
```

静态验收可直接使用仓库内的逐局数据和新构建。在同一 PowerShell 中执行以下命令，输出每版的平均绝对误差。CLI 同时返回基础分、手工评估分和用于实战的 NNUE 静态分。

```powershell
$rows = @(Get-Content -Encoding utf8 docs/nnue-v4-holdout.jsonl | ForEach-Object { $_ | ConvertFrom-Json })
foreach ($version in 3, 4) {
    $model = "modules/xiangqi-engine/models/xiangqi-v$version.nnue"
    $scores = @($rows | ForEach-Object { "$($_.board) $($_.turn)" } | & $engine nnue-features --nnue $model --search-score)
    if ($LASTEXITCODE -ne 0 -or $scores.Count -ne $rows.Count) { throw "评分未完成" }
    $errors = for ($i=0; $i -lt $rows.Count; $i++) {
        $cp = [int](($scores[$i] -split '\s+')[2])
        [Math]::Abs($cp - $rows[$i].teacherCpRed)
    }
    "v$version MAE = {0:F2} cp" -f ($errors | Measure-Object -Average).Average
}
```

### 实验用的将帅列与车炮特征

`nnue_train_pairs.py --king-files` 保留原有 1,261 行，另加 2,160 行。红帅和黑将分别按九宫中的 D、E、F 列分桶。每个桶包含红车、红炮、黑车、黑炮各 90 格。棋子落点使用全盘绝对坐标。将帅在同列内进退仍由原有棋子位置行编码。炮与将之间的隔子数须由网络从盘面学习。

原有权重使用 `XQNNUE1` 格式。扩展权重使用 `XQNNUE2` 格式，新增行放在旧输入表之后、隐藏偏置之前。从 v3 继续训练时，新增行从零起步，开发局面的起始整数评分与 v3 逐分核对。`--fixed-epochs` 使两种架构采用相同的候选对顺序、回放抽样与更新次数，并导出最后一轮。

C++ 的 `search` 命令通过 `--nnue FILE` 显式载入实验权重。加载时，将同一落点的车炮基础行和两侧将位关系行预先加成 32 位整数。通常的车炮走子只需更换落点对应的行。将帅横移跨列时，累加器另外记录其余车炮要替换的行，在该分支第一次需要估值时更新。

## 网页试下

默认服务使用手工评估。要在同一台电脑并行测试候选模型，在仓库根目录新开 PowerShell，运行以下命令启动第二个服务。

```powershell
$env:CHESS_CPP_PORT = "8790"
npm run engine:build
$env:CHESS_CPP_NNUE = (Resolve-Path "modules/xiangqi-engine/models/xiangqi-v4.nnue").Path
npm run engine:serve
```

在另一个 PowerShell 窗口运行以下命令启动测试网页。手机浏览器测试时，将地址中的 `localhost` 换成电脑的局域网 IP。访问该地址的 `/health` 可确认 `evaluator` 为 `nnue`、`model` 为 `xiangqi-v4.nnue`。在棋盘设置的「AI 每步用时」中输入 1 秒即可试下。

```powershell
$env:EXPO_PUBLIC_CHESS_CPP_URL = "http://localhost:8790"
npm run web
```

## 第一版训练与复现

在仓库根目录构建 Release。标注需要支持 `xiangqi` 的 Fairy-Stockfish 大棋盘版，训练需要 Python 3.10 及以上、NumPy 和 PyTorch。本次训练使用 CPU。支持 CUDA 的 PyTorch 可以通过 `--device cuda` 训练。[Fairy-Stockfish 官方发布](https://github.com/fairy-stockfish/Fairy-Stockfish/releases/tag/fairy_sf_14)

```powershell
npm run engine:build
$run = "play/learning/nnue-v1"
$engine = "modules/xiangqi-engine/build/release/chess-cpp.exe"
python -B scripts/learning/nnue_teacher.py --teacher "$run/fairy-stockfish-14-lb.exe" --batch "D:\复盘\selfplay-200-60s" --batch "D:\复盘\selfplay-30-60s-20261208" --output "$run/positions.jsonl" --nodes 8192 --workers 3
python -B scripts/learning/nnue_train.py --labels "$run/positions.jsonl" --engine $engine --model "$run/candidate.nnue" --report "$run/report.json"
```

标注程序首次执行时冻结两个批次的已完局清单及文件哈希，重跑时接着处理未完成分块。新增完局或改变标注预算时，换一个输出目录创建新的快照。程序从实际自弈的行棋前局面取样，从预置谱的第一手开始重建连续未吃子和重复历史。它排除已进入重复历史的分支、连续至少 50 个半回合未吃子的局面、保留的验收起点和教师报告杀棋的局面。黑方行棋的教师分先转换为红方视角。批次终局结果另行保存，本次训练只使用教师普通分。

训练和验证按原始棋谱来源分组，并排除两边共有的对称局面。训练侧采用左右镜像和旋转交换红黑的增强。报告给出独立验证集上对教师评分的平均绝对误差及均方根误差，并逐局面对比 Python 与 C++ 的整数结果。

## 推理与核验

项目内的第一版权重为 `modules/xiangqi-engine/models/xiangqi-v1.nnue`，共 323,352 字节，SHA-256 为 `ecfc5bd0dad04542bea3cc0f4e9b66686aebf9866456fa2e0507e945b96123cf`。两版权重共用 `XQNNUE1\0` 格式，文件头给出小端的输入数、隐藏层宽和输出除数。权重按输入行、隐藏偏置、输出行、输出偏置排列。搜索线程按深度保存 32 位累加器。走子先记录棋子位置变化，真正需要评分时才从最近算好的父局面更新。撤销直接回到父层，剪枝或命中评分缓存的分支可以省去这次计算。输出按 64 缩放，残差限制在 ±4,000 分。

```powershell
$model = "modules/xiangqi-engine/models/xiangqi-v1.nnue"
& $engine eval start red --nnue $model
& $engine search start red 32 5000 1 --nnue $model
@("start red", "start black") | & $engine nnue-features --nnue $model
npm run engine:test
```

`eval` 和批量命令均输出红方视角，批量三列依次为子力与位置表、完整手工评估、NNUE 评估。`search` 返回根节点行棋方视角。换色测试使用现有 `scripts/learning/arena.mjs --plan <文件>`，给其中一方设置 `{"name":"NNUE v1","weights":null,"nnue":"模型的绝对路径"}`，另一方使用 `{"name":"classical","weights":null}`。可续跑的计划会一并校验模型文件的指纹。

## 首批实验

58 盘已完成对局产生 4,081 个带教师分的独立局面。Fairy-Stockfish 14 LB 使用手工评估、单线程、每个局面 8,192 节点，只取完整迭代中的确定普通分，深度中位数为 8。3,748 个局面参与拟合，另有三个独立来源的 333 个局面用于验证。24 轮训练后，量化网络的平均绝对误差为 137.23 分，完整手工评估为 262.56 分，单独子力与位置表为 178.13 分。这里衡量的是与该教师的数值一致程度，实战表现要单独做同预算换色对弈。

两种引擎的分值尺度不同。只用训练集拟合一个系数 0.553 来缩放手工分，验证误差也会降至 152.24 分。NNUE 在这个基线上进一步降低约 9.9%。教师优势至少 100 分的 307 个验证局面中，手工和 NNUE 分别判对优势方 303、304 个。

在同机、单线程、每步 5 秒的三轮交错测试中，完整迭代深度中位数如下。每种评估均通过现有 13 道战术题。

| 局面 | 手工 | NNUE |
| --- | ---: | ---: |
| 标准开局 | 7 | 8 |
| 中局基准 | 9 | 10 |
| 双马残局 | 11 | 10 |
| 带历史的第 12 回合 | 7 | 8 |

另选两个保留的残局起点，让 NNUE 和手工评估各执红、黑一次。四盘同时运行，每方每步 5 秒、单线程，沿用相同搜索与对局裁判。结果为三和、一盘未决。车兵残局中，NNUE 执黑时双方连续 60 个半回合未吃子判和，执红时达到实验的 120 个半回合上限，记录为 `*`。马兵残局的两盘均因连续 60 个半回合未吃子判和。这四盘还不足以估算棋力变化。逐步记录和四份 ICCS PGN 保存在本地 `play/learning/nnue-v1/paired-5s/`。

## 第二版训练与复现

第二版继续训练第一版的 128 维网络，文件为 `modules/xiangqi-engine/models/xiangqi-v2.nnue`，大小 323,352 字节，SHA-256 为 `80a100668ffd5025857ee23b1697a4210bf3be727d9987a56ce08e2ca10d92f3`。网页服务可直接加载。iOS 在安装 Pods 时通过 `XQ_EXPERIMENTAL_NNUE=1` 或 `2` 指定打包的权重版本，默认使用手工评估。

训练快照包括 68 盘已完成的自对弈，以及从初始局面按六个不同首着生成的 36 条合法变化。Fairy-Stockfish 14 LB 用每局面 16,384 节点打分，完整搜索深度中位数为 9 层。去重后有 6,144 个普通分，5,486 个参与最终训练，362 个来自第一版冻结的验证来源，另有 296 个属于整组留出的相局。训练与验证按来源隔离，并检查镜像或红黑轮换后的重合局面。训练数据生成依赖本机的真实棋谱、第一版冻结数据和已完成的第一版验收赛。首次运行时冻结清单，重现本次标签要使用原快照和分块顺序。

```powershell
$v1 = "play/learning/nnue-v1"
$v2 = "play/learning/nnue-v2"
$weights = "modules/xiangqi-engine/models/xiangqi-v1.nnue"
$engine = "modules/xiangqi-engine/build/release/chess-cpp.exe"
$teacher = "$v1/fairy-stockfish-14-lb.exe"
python -B scripts/learning/nnue_teacher_v2.py --teacher $teacher --v1 $v1 --batch "D:\复盘\selfplay-200-60s" --batch "D:\复盘\selfplay-30-60s-20261208" --output "$v2/positions.jsonl" --nodes 16384 --workers 4
python -B scripts/learning/nnue_train.py --labels "$v2/positions.jsonl" --engine $engine --model "$v2/candidate.nnue" --report "$v2/report.json" --split-report "$v1/report.json" --reference-labels "$v1/positions.jsonl" --reference-model $weights --initialize $weights --challenge-group teacher-lines-elephant --epochs 12 --lr 0.00045
python -B scripts/learning/nnue_relabel_challenge.py --teacher $teacher --labels "$v2/positions.jsonl" --group teacher-lines-elephant --nodes 65536 --workers 6 --output "$v2/challenge-65536.jsonl"
```

在预留的两个开发来源上，第一版、从头重训、从第一版继续训练的教师评分平均绝对误差分别为 209.21、207.15、191.10 分，因此采用继续训练。严格绑定镜像和红黑对称权重在另一组开发局面上加大了误差。现用模型在对称局面上仍有分差。

### 局面评分

同一行使用完全相同的局面和教师标签，表中单位为分，越低表示越接近教师。最后三行使用每局面独立启动的全新教师进程，每次 65,536 节点，深度中位数为 11。少子残局与接近均势是相局盲测的子集。

| 局面 | 数量 | 教师节点 | 第一版 MAE | 第二版 MAE |
| --- | ---: | ---: | ---: | ---: |
| 第一版原始验证局面 | 333 | 8,192 | 137.23 | 128.73 |
| 同三个来源，按第二版快照重标 | 362 | 16,384 | 129.47 | 122.71 |
| 独立相局 | 296 | 16,384 | 200.57 | 189.00 |
| 独立相局，更深教师复核 | 296 | 65,536 | 210.84 | 198.72 |
| 其中车马炮合计少于六枚 | 48 | 65,536 | 243.67 | 211.40 |
| 其中教师评分绝对值低于 100 | 59 | 65,536 | 122.20 | 108.64 |

在更深教师的 296 局面上，按训练集系数校准的手工评估 MAE 为 184.45，59 个接近均势的局面上为 59.13。相局样本来自同一首着家族。四倍节点复核使教师自身评分平均变化 43.69 分，逐局数据保存在本地 `challenge-65536.jsonl` 和 `challenge-audit.json`。

### 推理耗时

使用同一份第一版权重与单线程，单独比较累加器实现。固定深度七轮交错运行，首着、评分、节点数相同。下表的耗时为中位数。最后一列单独使用每步 5 秒、各三轮，对比完整迭代深度中位数。

| 局面 | 固定深度 | 每步更新 | 按需更新 | 5 秒深度变化 |
| --- | ---: | ---: | ---: | --- |
| 开局 | 6 | 266 ms | 201 ms | 8 → 8 |
| 中局 | 7 | 158 ms | 119 ms | 9 → 10 |
| 双马残局 | 9 | 546 ms | 389 ms | 10 → 10 |
| 带历史的第 12 回合 | 6 | 421 ms | 322 ms | 7 → 8 |

原始记录位于本地 `play/learning/nnue-v2/inference-profile.json`。同一冻结程序上只更换 v1、v2 权重的 5 秒测试单独保存在 `benchmark.json`，用于区分评分变化和推理代码提速。

### 换色对弈

固定同一个位棋盘 C++ 程序、每方单线程，只更换模型权重。两版均通过 13 道战术题。单步 5 秒、各三轮的完整搜索深度中位数分别是开局 8 → 7、中局 9 → 9、双马残局 10 → 10、带历史中局 7 → 8。

| 每步预算 | 换色起点 | 第二版胜 | 和 | 第二版负 | 达到实验手数上限，未决 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 5 秒 | 2 个中局 | 2 | 0 | 1 | 1 |
| 350 毫秒 | 4 个中局、2 个残局 | 5 | 4 | 2 | 1 |

所有起点及其对称等价局面均已从训练标签排除。5 秒赛最多走 84 个半回合，350 毫秒赛最多走 200 个半回合。在 350 毫秒组，两个残局起点的四盘合计一胜一和两负。每组起点很少，尤其是有结果的 5 秒棋只有三盘，因此保留为可切换实验权重。完整结果在本地 `play/learning/nnue-v2/acceptance.json`，16 份 PGN 在同目录的 `paired-5s/` 和 `paired-350ms/`。

## 第三轮选着诊断与换色赛

先冻结 100 个来自真实赛事的局面。CCPD 的世界智力运动会、亚洲杯和全国象棋王位赛棋谱中，有 35 盘通过项目 C++ 引擎整盘回放，每盘相邻采样至少相隔 8 个半回合。20 个开局、50 个中局、30 个残局各自带行棋方、可逆历史和未吃子计数。红黑各先行 50 次。整盘来源、水平镜像和换色旋转均列入本轮训练排除。原始棋谱由 Yu-Han Tseng 与 Bo-Nian Chen 发布，采用 CC BY 4.0 许可。[CCPD 数据集](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset) · [许可](https://creativecommons.org/licenses/by/4.0/)

### 第一步，比较 5 秒实际着法

同一 Release 引擎、单线程，每个局面分别用默认手工评估和 v2 搜索 5 秒。Fairy-Stockfish 14 LB 在同一父局面上，对双方着法及教师自由搜索的首着分别限制根着，每个候选 65,536 节点。相对损失取其中最高普通分减所选着法的分数。出现重复、杀棋或不完整评估时按指标分别排除。对于达到 150 分的失误或杀棋分歧的不同着法，再以双倍节点复核。

| 阶段 | 局面 | 分歧中可比较普通分 | 教师偏好手工 / v2 / 同分 | v2 着法减手工着法，平均分 |
| --- | ---: | ---: | ---: | ---: |
| 开局 | 20 | 17 | 12 / 5 / 0 | −27.94 |
| 中局 | 50 | 38 | 18 / 19 / 1 | +3.26 |
| 残局 | 30 | 17 | 13 / 3 / 1 | −27.59 |

两者有 27 次走法完全相同。91 个能与共同最佳候选比较的局面中，手工与 v2 的平均损失为 23.79 和 32.09 分，严重丢分分别为 3 次和 2 次。两个模型深度中位数都是 8 层。43 个教师近均势局面里，教师、v2 静态、v2 搜索后的评分绝对值中位数依次为 15、78、43 分。

世界智力运动会第 19 号棋谱第 11 个半回合后，黑方在“炮8进6”和“车1平4”之间选择。v2 静态给前者多 94 分，又在 5 秒搜索后采用它。教师判前者比后者差 165 分，双倍节点下仍差 157 分。整体 43 个教师倾向手工着法的分歧里，v2 的静态估分在 29 处也更偏爱自己所选着法。双方各有 49 处分歧在深度 4 到 5 秒搜索之间换过着法。训练首先修正同一父局不同着法的相对估分。

本地 `play/learning/nnue-v3/decisions-v2/` 保存逐局选择、教师主变、复核分数与示例 PGN。`calibration.json` 单独比较局面估分，保留静态、搜索后和按旧训练集系数校准的手工静态分。

### 第二步，成对训练 v3

改用另外 8 项赛事的 103 盘完整对局。每个父局取深度 5 的两个教师候选，加上实战着去重；每个后继用一个新的教师进程，带可逆历史，单线程搜索 65,536 节点。规则筛选后有 381 个父局、959 个后继。281 个父局用于训练，100 个父局来自整组留出的全国锦标赛和银荔杯，用于选择轮次。新样本的父局和后继均排除了诊断与比赛保留局面的对称类。

从 v2 继续训练，同时优化后继绝对分和同父两着的分差，并混入原训练集的 5,486 个局面。按开发集上的整数模型分差误差选择第 2 轮，265 个开发后继的 C++ 与 Python 整数评分完全一致。v3 权重大小 323,352 字节，SHA-256 为 `c576f1ffe965741dbd5c2a6f7b5625e6f45d802f65697a96841f3f8f33b49b42`。

| 开发集指标 | v2 | v3 |
| --- | ---: | ---: |
| 候选后继静态评分 MAE | 136.75 | 119.24 |
| 其中 144 个近均势后继的 MAE | 105.50 | 82.78 |
| 同父候选分差 MAE | 95.62 | 89.31 |
| 仅按静态分选着的平均损失 | 35.71 | 37.19 |
| 静态选着损失至少 150 分 | 5 / 100 | 5 / 100 |

在旧相局的 296 个独立重标局面上，v2 → v3 的静态 MAE 为 198.72 → 191.04，59 个近均势局面为 108.64 → 92.83，48 个少子残局为 211.40 → 212.75。该旧数据仅用于训练完成后的回归检查。

同样输入和参数独立重训后，v3 权重逐字节一致。固定深度的 13 道战术题中，默认手工、v2、v3 均解出全部题目。

### 原 100 局面的选着回测

v3 冻结后再次用每步 5 秒选着。复用第一次手工搜索的结果，把手工、v2、v3 及教师推荐着法合在一起，按相同预算给每着评分。91 个三方均有普通分的局面如下。分数越低，表示所选着法越接近教师在候选中评出的最佳着。

| 指标 | 默认手工 | v2 | v3 |
| --- | ---: | ---: | ---: |
| 19 个开局的平均损失 | 14.00 | 36.42 | 29.68 |
| 47 个中局的平均损失 | 35.55 | 33.51 | 38.15 |
| 25 个残局的平均损失 | 11.28 | 28.28 | 23.80 |
| 全部 91 个的平均损失 | 24.38 | 32.68 | 32.44 |
| 严重失误（至少 150 分） | 3 | 2 | 4 |

v3 解决了 v2 的一处中局重错，又新增三处。上面的“炮8进6”实例里，v3 换成“车1平8”，教师在两档预算下判它比“车1平4”损失 225 和 226 分。43 个近均势局面的静态 MAE 从 101.44 降到 88.47，5 秒搜索后的评分 MAE 从 61.60 降到 56.37。测试集曾用于决定训练方向，因此本节衡量原问题有多少得到修正，独立实战见换色赛结果。

使用本轮冻结文件复跑，可在 PowerShell 中执行下列命令。重训输出单独命名，避免覆盖对弈使用的模型。首次复现数据准备还需要 v1、v2 本地冻结实验及本轮赛事来源清单。

```powershell
$r = "play/learning/nnue-v3"
$p = "play/learning/nnue-v2"
$eng = "modules/xiangqi-engine/build/release/chess-cpp.exe"
$teacher = "play/learning/nnue-v1/fairy-stockfish-14-lb.exe"
$v2model = "modules/xiangqi-engine/models/xiangqi-v2.nnue"
python -B scripts/learning/nnue_decision_positions.py --engine $eng
python -B scripts/learning/nnue_decisions.py --engine $eng --model $v2model --teacher $teacher --positions "$r/decision-positions.json" --out "$r/decisions-v2" --ms 5000 --workers 10
python -B scripts/learning/nnue_decision_pairs.py --engine $eng --teacher $teacher --nodes 65536 --workers 10 --output "$r/decision-pairs.jsonl"
python -B scripts/learning/nnue_train_pairs.py --initial $v2model --replay "$p/positions.jsonl" --prior-report "$p/report.json" --earlier-labels "play/learning/nnue-v1/positions.jsonl" --benchmark-labels "$p/challenge-65536.jsonl" --reviewed "$r/decisions-v2/positions.jsonl" --pairs "$r/decision-pairs.jsonl" --exclude "$r/decision-excluded-positions.json" --exclude "$r/arena/excluded-positions.json" --engine $eng --model "$r/repro/v3.nnue" --report "$r/repro/report.json"
python -B scripts/learning/nnue_decisions.py --engine $eng --model "$r/repro/v3.nnue" --teacher $teacher --positions "$r/decision-positions.json" --out "$r/repro-decisions" --ms 5000 --workers 5 --reuse "$r/decisions-v2"
```

### 第三步，独立 5 秒换色赛

比赛使用同一个 Release 程序，双方各 1 线程，v3 对项目默认手工评估。起点提前冻结，在 65,536 和 262,144 两档教师节点下，3 个红优、3 个黑优、2 个均势起点的分类一致。每个起点交换双方各走一盘，保留起点前的合法行棋历史。32 条预留来源轨迹的 3,380 个对称类与本轮成对数据的父局及后继均无重合。

| 起始条件 | 盘数 | v3 胜 | 和 | v3 负 | 达到上限未决 |
| --- | ---: | ---: | ---: | ---: | ---: |
| v3 执优势方 | 6 | 3 | 0 | 2 | 1 |
| 手工执优势方 | 6 | 0 | 0 | 6 | 0 |
| 接近均势 | 4 | 1 | 0 | 0 | 3 |
| 全部 | 16 | 4 | 0 | 8 | 4 |

中局和残局两个子集各为 2 胜、4 负、2 未决。10 盘将死、2 盘困毙、4 盘达到 160 个新增半回合上限。总计走了 1,457 个新半回合。双方每次搜索的预算为 5 秒，有用时记录且大于零的着法中位耗时为 5,003 毫秒。按这 8 个起点，v3 执优兑现 3/6，手工为 6/6。v3 继续作为实验权重，默认手工评估适用于正式对弈。

按每方第 1、7、13……次行棋机会抽样，教师分别对走前和走后的完整历史使用 131,072 节点复核。258 个抽样点剔除重复、杀棋、唯一合法着等后，v3 的严重丢分为 5/68（7.35%），手工为 7/62（11.29%）。达到 200 分时分别为 4/68 和 6/62。该指标只涵盖可比较的抽样着。可复盘第 6 对 v3 执红的残局：教师起始红优 297 分，最终红方被困毙；换色后手工执红取胜。棋谱文件为 `pair-00006-red-a.pgn` 和 `pair-00006-red-b.pgn`。

本地 `play/learning/nnue-v3/arena/` 中，`evaluation-plan.json` 是预先确定的比赛方法，`results.json` 是最终结果，`teacher-review.json` 记录教师抽样。全部 16 份 ICCS PGN 在 `nnue-v3-vs-classical-5s-pgn.zip` 中，可以解压后在棋谱页面逐盘导入。网页服务可以通过环境变量 `CHESS_CPP_NNUE` 指向 `modules/xiangqi-engine/models/xiangqi-v3.nnue` 来试用这份候选。

### 第 6 对第 102 回合的搜索回归

红走车六平八后，黑将５平４与红帅同路。红仕一旦离开这一路就会将帅照面，因而无法吃掉接下来平中将军的黑卒。按项目规则，从黑方平将算起，黑方可在 17 个半回合内迫胜。旧版 v3 在红方第 11 层搜索中把平将当作排在第七位的普通静着，降一层试探后跳过复搜，最终给车六平八 0 分。

手工评估和 NNUE 共用这项搜索修正。将帅横移后，如果同路将帅之间只有一枚敌子，引擎会优先搜索并保留该着深度。未过河的兵卒本来就不能横移，因而排除在外。在靠近根节点的前四个半回合形成牵制时，该分支允许随后第 5、6 个半回合的将军各延伸一层。置换表按额外延伸的剩余窗口区分可复用的分数。

回放真实历史，v3 单线程在原局第 10 层选择车六退四，第 11、12 层选择车六退五。这两着均在独立参考引擎逐着评为均势的七种防守内。第 11 层节点数从 2,281,719 增至 2,710,185。四种镜像与换色组合在第 11 层均选到防守，第 12 层仍有一个上下翻转并换色的局面走入败线。可用 `ctest --test-dir modules/xiangqi-engine/build/release -C Release -R search-flying-general-pin --output-on-failure` 回放原局。

保留每步 5 秒预算，在原局用手工评估和 v3 各测 1、2 线程，每种配置两次。旧版 8 次中有 1 次选到参考引擎评为均势的防守，新版 8 次全部选到。网页服务自动分配 8 线程时，默认手工评估两次都走相七进九，独立启用 v3 的服务两次都走车六退五。

另从 28 盘赛事棋谱中抽取 30 个局面，开中残各 10 个，排除第 6 对的局面及其对称变换。5 秒单线程的搜索深度中位数都是 8 层。26 个可比较普通分数的局面中，以距参考引擎评出的候选最佳着至少 150 分计，手工评估的重错仍为 0 处，v3 仍为 1 处。四个固定深度的性能局面中，两种评估的选着和评分均一致。五轮交错测试的各局耗时中位数相加，手工评估从 1,354 增至 1,379 毫秒，v3 从 714 增至 781 毫秒。本地逐局结果在 `play/learning/nnue-v3/arena/review-pair-06/zero-fix/benchmark/`。

### 第 3 对的车炮战术

第 16 回合，手工引擎第 6 层已搜到黑车横移抓车。红车若反吃，另一辆黑车便能吃仕将死。搜索现对对手首次应着中的一种威胁多看一层：车走到空点后，新攻击一辆没有其他棋子保护的敌车，且尚有至少三层普通搜索。该着保留完整深度，同时将军时只延伸一次。原局搜索节点从 439,791 增至 710,507，选着由炮七平三（红 +219）变为炮七退二（红 +150）。两档参考搜索判前者均为黑杀，判后者为红 −68、−84。手工评分仍高估红方。

第 54 回合，v3 第 9 层的主变包含黑车吃炮。吃炮后，子力加位置表给红 −696，网络修正 +848，裸模型输出红 +152。红车的连续将军又把搜索带回同一盘面。现在 NNUE 用于行棋时，若子力加位置表的绝对值超过 400 分，且网络向另一侧修正超过 200 分，则按子力差大小逐渐降低超出部分的权重，到 600 分时超出部分只计一半。这条规则对红黑对称。训练和校验可继续用 `eval --nnue` 与 `nnue-features` 读取裸模型输出。修正后该吃炮局面的静态搜索估值为红 −172，第 9 层改走车七进一将军，报红 −147。两档参考引擎给这手红 −353、−346，仍判红方较差。

用 Fairy-Stockfish 对这两局的全部 47、37 个合法着各自限根，单线程分别用 524,288 和 1,048,576 节点复核。不同着法只要在两档均达到回归标准即可通过。回放原局的命令为 `ctest --test-dir modules/xiangqi-engine/build/release -C Release -R search-tactical-losses --output-on-failure`。独立赛事抽样和逐着评分在 `play/learning/nnue-v3/arena/review-pair-03/validation/`。

将相同的 NNUE 修正用于有独立参考分的静态局面，265 个开发子局的平均绝对误差从 119.24 降到 118.01 分，296 个既有验证局面从 191.04 降到 179.38 分。网页接口按 5 秒、自动 8 线程复测，手工版第 7 层选炮七退二（+176），v3 第 10 层选车七进一（−172）。原版在较深的一轮也可能改走这两着，因此错误复现采用比赛当时的固定深度。

## 使用 Fairy 内置象棋网络标注中局

`scripts/learning/nnue_decision_pairs.py` 支持 `--teacher-nnue xiangqi-83f16c17fe26.nnue`。配合赛事使用的 Fairy-Stockfish 14.0.1 XQ 可启用内置网络。标注器逐次核对引擎回显的网络名称。每个候选子局保留可逆历史并单独评分，只收取与最终首选应手相符的精确分。

2026 年 12 月 10 日的小规模实验从六个赛事取 35 个训练中局，共 82 个候选子局，混入 170 个旧残局，从 v3 继续训练两轮。训练前冻结开局组和测试局面。用网络的静态评分在已标注候选中选着，按 Fairy 的评分计算与最佳候选的分差，同分着均分选择概率。

| 留出集 | 局面数 | v3 平均损失（cp） | 候选平均损失（cp） |
| --- | ---: | ---: | ---: |
| 已结束对局中两档教师预算首选一致的中局 | 8 | 34.50 | 44.38 |
| 另外两个赛事的中局 | 11 | 83.64 | 83.64 |

现用模型保留 v3。该对照考察候选排序，整盘胜率和限时搜索选着另需独立验证。
