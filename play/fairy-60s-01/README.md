# 每步 5 秒与 60 秒对照

Fairy-Stockfish 14 LB 的中国象棋变体，固定搜索 4 层或 9 层，标准开局，交换先后手。每个引擎每局使用一个线程。5 秒组复用上一轮的四盘对局。

| 自研引擎预算 | 总得分（满分 4） | 自研引擎着数 | 深度中位数 | 节点数中位数 | 耗时中位数 |
|---|---:|---:|---:|---:|---:|
| 5 秒 | 2.5 | 147 | 7 | 1,305,729 | 5,001 ms |
| 60 秒 | 4 | 152 | 9 | 14,864,256 | 60,001 ms |

| 完整棋谱 | 对手深度 | 自研执子 | 自研结果 | 总手数 | 自研深度中位数 |
|---|---:|---|---|---:|---:|
| [cpp-5000ms-black-fairy-d4](../fairy-match-01/cpp-5000ms-black-fairy-d4.json) | 4 | 黑 | 胜 | 90 | 8 |
| [cpp-5000ms-black-fairy-d9](../fairy-match-01/cpp-5000ms-black-fairy-d9.json) | 9 | 黑 | 负 | 81 | 8 |
| [cpp-5000ms-red-fairy-d4](../fairy-match-01/cpp-5000ms-red-fairy-d4.json) | 4 | 红 | 胜 | 65 | 7 |
| [cpp-5000ms-red-fairy-d9](../fairy-match-01/cpp-5000ms-red-fairy-d9.json) | 9 | 红 | 和 | 58 | 7 |
| [cpp-60000ms-black-fairy-d4](cpp-60000ms-black-fairy-d4.json) | 4 | 黑 | 胜 | 56 | 9 |
| [cpp-60000ms-black-fairy-d9](cpp-60000ms-black-fairy-d9.json) | 9 | 黑 | 胜 | 82 | 8 |
| [cpp-60000ms-red-fairy-d4](cpp-60000ms-red-fairy-d4.json) | 4 | 红 | 胜 | 33 | 9 |
| [cpp-60000ms-red-fairy-d9](cpp-60000ms-red-fairy-d9.json) | 9 | 红 | 胜 | 131 | 9 |
