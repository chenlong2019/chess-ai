# C++ 引擎对 Fairy-Stockfish 14 LB

标准中国象棋开局，双方各用一个搜索线程。C++ 每步预算为 1 秒或 5 秒，Fairy-Stockfish 使用 xiangqi 变体、默认技能和固定深度 4 或 9。每组交换先后手各一局。

| 棋谱 | C++ 执子 | 每步预算 | 对手深度 | C++ 结果 | 总手数 | C++ 搜索深度中位数 |
|---|---|---:|---:|---|---:|---:|
| [cpp-1000ms-black-fairy-d4](cpp-1000ms-black-fairy-d4.json) | 黑 | 1 秒 | 4 | 胜 | 48 | 6 |
| [cpp-1000ms-black-fairy-d9](cpp-1000ms-black-fairy-d9.json) | 黑 | 1 秒 | 9 | 负 | 79 | 6 |
| [cpp-1000ms-red-fairy-d4](cpp-1000ms-red-fairy-d4.json) | 红 | 1 秒 | 4 | 胜 | 73 | 6 |
| [cpp-1000ms-red-fairy-d9](cpp-1000ms-red-fairy-d9.json) | 红 | 1 秒 | 9 | 和 | 176 | 8 |
| [cpp-5000ms-black-fairy-d4](cpp-5000ms-black-fairy-d4.json) | 黑 | 5 秒 | 4 | 胜 | 90 | 8 |
| [cpp-5000ms-black-fairy-d9](cpp-5000ms-black-fairy-d9.json) | 黑 | 5 秒 | 9 | 负 | 81 | 8 |
| [cpp-5000ms-red-fairy-d4](cpp-5000ms-red-fairy-d4.json) | 红 | 5 秒 | 4 | 胜 | 65 | 7 |
| [cpp-5000ms-red-fairy-d9](cpp-5000ms-red-fairy-d9.json) | 红 | 5 秒 | 9 | 和 | 58 | 7 |

以上棋谱均可在页面的“棋谱 → 导入棋谱”中打开，文件内附 C++ 各手的深度、节点数和搜索耗时。

按项目规则禁长将、长捉。无合法着判负，合法局面同一行棋方三次重复判和。本次六局以无合法着结束，两局因三次重复判和。所有对局从相同标准开局出发，此样本仅用于分档摸底。
