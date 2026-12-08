# 中国象棋 NNUE 第一版

本版替换普通搜索中的静态评估。输入为 14 种棋子在 90 个格子上的位置和一位行棋方标记，隐藏层宽 128。训练目标是教师的红方视角分数。已有子力与位置表评分作为基础分，网络学习剩余差值。搜索仍负责应将、战术、长将长捉和 60 手裁决。

## 网页试下

默认服务使用手工评估。要在同一台电脑并行测试候选模型，在仓库根目录新开 PowerShell，运行以下命令启动第二个服务。

```powershell
$env:CHESS_CPP_PORT = "8788"
$env:CHESS_CPP_NNUE = (Resolve-Path "modules/xiangqi-engine/models/xiangqi-v1.nnue").Path
npm run engine:serve
```

在另一个 PowerShell 窗口运行以下命令启动测试网页。手机浏览器测试时，将地址中的 `localhost` 换成电脑的局域网 IP。访问该地址的 `/health` 可确认 `evaluator` 为 `nnue`。

```powershell
$env:EXPO_PUBLIC_CHESS_CPP_URL = "http://localhost:8788"
npm run web
```

## 训练与复现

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

项目内可直接使用的模型为 `modules/xiangqi-engine/models/xiangqi-v1.nnue`，共 323,352 字节，SHA-256 为 `ecfc5bd0dad04542bea3cc0f4e9b66686aebf9866456fa2e0507e945b96123cf`。头标记为 `XQNNUE1\0`，随后为小端的输入数、隐藏层宽和输出除数。权重按输入行、隐藏偏置、输出行、输出偏置排列。每个线程维护独立的 32 位累加器，走子、吃子与撤销只加减涉及的特征行。网络输出按 64 缩放，残差限制在 ±4,000 分。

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
