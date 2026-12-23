# 揭棋信息集引擎 JQ2

本模块实现《中国象棋揭棋 AI 算法总体架构与详细设计方案》V1.0。源码在 `modules/jieqiv2-engine`，命名空间为 `jq2`。原 `modules/jieqi-engine` 继续提供 V2.2.0 算法与应用默认服务。两套引擎可以单独编译，也能在同一个 CMake 工程中链接。

## 在应用里使用

从「揭棋 → AI 对战」进入，开局点「对手引擎」，局中点「设置」给红黑双方分别选引擎。选择「JS · JQ2」可在本机体验信息集搜索。三个 C++ 档位由同一个 JQ2 内核运行，使用不同的评估和搜索策略。

| 菜单 | `--profile` | 评估与搜索 |
| --- | --- | --- |
| C++ · 入门 | `basic` | M3 的 UCT 和期望子力，与 `--basic` 一致 |
| C++ · 进阶 | `static` | 静态位置评估、行动排序、逐步加宽，与 `--local-depth 0 --quiescence 0` 一致 |
| C++ · 高级 | `tactical` | CLI 默认策略，增加战术预查、两手先验、局部明子搜索和吃子延伸 |

应用默认「自动」，沿用经典 C++ 优先、经典 JS 备用。显式选择后只运行指定引擎。网页用 `npm run jieqi:serve` 启动 C++ 服务，iOS 通过 `JieqiEngine.searchV2` 本机调用，更新 C++ 后需重新构建 App。未提供原生模块的设备可用 JS。详见[对局设置与服务地址](../jieqi-engine/README.md#选择引擎)。

## 在本机运行

需要 Node.js 24、CMake 3.16 以上和 C++17 编译器。在仓库根目录执行以下命令。Windows 上已经使用 MinGW GCC 和 Ninja 验证。

```powershell
npm run jieqiv2:test
npm run jieqiv2:bench
npm run jieqiv2:compare -- --a tactical --b basic --pairs 2 --iterations 256
```

`jieqiv2:test` 先构建再跑 CTest 和 Node 交叉验证。`jieqiv2:bench` 和 `jieqiv2:compare` 都需要先完成构建。只编译时用 `npm run jieqiv2:build`。若需指定 Windows 编译工具链，首次配置可执行 `cmake -S modules/jieqiv2-engine -B modules/jieqiv2-engine/build/release -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=ON`。

独立分析开局可以直接运行归档里的可执行文件。构建目录下的同名文件也支持这些参数。

```powershell
$ai = 'modules/jieqi-engine/release/jieqiv2/v1.0.1/jieqiv2-ai.exe'
& $ai --opening --analyze --profile tactical --ms 1000
& $ai --opening --analyze --iterations 512 --seed 17
```

去掉 `--opening` 时，进程从标准输入读取一行 `JQ2`，默认返回 `{ "from": 64, "to": 1 }` 这样的着法对象，终局返回 `null`。`--analyze` 返回所有候选和统计。`--batch` 每行处理一个独立请求，每个请求重新创建树和随机流。批处理默认返回不含候选数组的统计，配合 `--analyze` 可查看详情。协议错误以非零状态退出，错误写入标准错误。

## 规则和信息边界

| 位置 | 约定 |
| --- | --- |
| 发牌 | 红先。双方独立洗牌，各有车马象士炮各 2 枚和兵 5 枚，将帅固定。每方使用 15 个起始槽，ID 表示槽位，不编码底牌。 |
| 暗子 | 首走和攻击范围按原位。允许首次吃子，禁止原地翻开。移动成功后立即按真实棋种生效，包括本手造成的将军。 |
| 暗吃 | 对局中只有吃子方能看见被吃暗子的身份。终局公开全部被吃暗子，仍在盘上的暗子保持盖住。被吃明子始终可见。 |
| 明子 | 仕士全盘斜走一步，象相可以过河，马腿和象眼受阻挡限制。炮空走不隔子，吃子必须隔一子。将帅只在九宫内走，禁止自陷将军和将帅照面。 |
| 悔棋 | 每次撤回一手，恢复被吃前所在格、原底牌、明暗、行动方、时钟、棋谱和增量哈希。认输和协议和棋后不可再悔棋。 |
| 终局 | 优先检查缺将、将死或困毙。相同棋面和行动方第三次出现时，从第一次到第三次完整统计双方每手将军情况。仅一方一直将军则该方负，否则和棋。随后检查只剩将帅和连续无吃和棋。 |
| 可调规则 | `RuleConfig` 默认无吃上限为 120 个半回合，设为 240 可按 120 个完整回合计。支持关闭将军提示、长将判负，以及限制明士、明象。关闭提示后仍按公开棋面计算将帅安全。 |

`FullGameState` 和 `Record` 包含底牌，只能保存在可信裁判一侧。`BuildObservation` 为指定棋手生成 `Observation`，每个事件通过 `mover` 和 `captured` 指向 `pieces`，由 `visibleType` 提供该视角可见的身份。`capturedHidden` 表示被吃前的明暗，不等于当前有查看权限。显示顺序和透明度由界面决定。输入检查会校验库存、占位、将军信号和走法历史。

`RuleHash` 用于裁判与回滚检查。三次同局按可逆区间的整盘棋子逐格比较，不依赖哈希碰撞概率。`ObservationHash` 只编码当前视角可见的信息、历史和规则。`BeliefState::fingerprint()` 描述剩余库存和身份约束。即使真实发牌不同，只要该方观察相同，决策输入就相同。使用相同构建、信念约束、搜索参数、策略种子和固定模拟次数可以复现结果。发牌种子和策略种子应独立，禁止将底牌或发牌种子交给 AI。

## 源码导航

| 设计阶段 | 主要入口 | 与原引擎的关系 |
| --- | --- | --- |
| M1 裁判和观察 | [referee.hpp](include/jieqiv2/referee.hpp)、[observation.cpp](src/observation.cpp) | 复用棋格、棋种和走法几何，增加真实身份、观察过滤、历史校验与回滚。 |
| M2 概率模型 | [belief.hpp](include/jieqiv2/belief.hpp)、[belief.cpp](src/belief.cpp) | 复用库存和子力值，引入按视角的联合约束与采样。 |
| M3 信息集搜索 | [search.hpp](include/jieqiv2/search.hpp)、[search.cpp](src/search.cpp) | 树节点只使用观察和信念，采样世界由模拟裁判保管。 |
| M4 战术与评估 | [evaluator.cpp](src/evaluator.cpp) | 复用已验证的位置评估和两手先验，独立维护局部搜索缓存。 |
| M5 自弈与验证 | [match.mjs](benchmarks/match.mjs)、[verify.mjs](benchmarks/verify.mjs)、[training.mjs](benchmarks/training.mjs) | 沿用发牌与换色方式，独立重放，按行动方视角导出训练样本。 |

## C++ 接入

```cpp
#include "jieqiv2/referee.hpp"
#include "jieqiv2/search.hpp"

void playOnePly() {
  auto game = jq2::CreateInitialState({}, 20261222);
  const auto before = jq2::BuildObservation(game, game.turn);
  const auto belief = jq2::BuildBelief(before);
  jq2::SearchConfig config;
  config.timeMs = 1000;
  const auto report = jq2::GetBestAction(before, belief, config);
  if (!report.best) return;
  const auto step = jq2::ApplyAction(game, report.best);
  if (!step.accepted) return;
  const auto after = jq2::BuildObservation(game, before.viewer);
  const auto updated = jq2::UpdateBelief(before, report.best, after, belief);
  const auto saved = jq2::SaveGame(game);
  auto restored = jq2::Replay(saved);
  jq2::UndoAction(game, step.undo);
}
```

将 `modules/jieqiv2-engine` 用 `add_subdirectory` 加入 CMake 工程，链接 `jieqiv2`。若上层已先添加 `jieqi` 目标则复用它。研究全明开局可用 `CreateInitialState(config, seed, true)` 或以 `CreateFromDeal(config, deal, true)` 导入固定全明牌局。固定发牌的 30 枚子依次为黑方和红方的起始槽，不含将帅。随机全明使用与原裁判一致的合法初始约束。C++ 和原 JS 的随机数生成器不同，跨语言精确重现请使用同一副 `deal`。`SaveGame` 和 `Replay` 针对从标准起始格发出的正常或全明棋谱，人工残局使用 `InitializePosition` 重建派生字段。

## TypeScript 和 JQ2 协议

```ts
import { analyze, createGame, nativeInput, observe, playMove } from './modules/jieqiv2-engine/js/engine.ts';

const game = createGame();
const view = observe(game, game.turn);
const line = nativeInput(view); // 只将这一行写给 C++ 进程
const { best } = analyze(view, { iterations: 128, seed: 17 });
const next = best && playMove(game, best.from, best.to);
```

`observe` 接受现有 `Game` 或符合当前视角的 `PublicGame`。它不会读取 `deal`、回滚链或对手私有的暗吃身份。终局时需传入服务端已经公开被吃暗子的棋谱。`analyze` 是独立的轻量参考实现，使用现有 TS 裁判、常规库存不放回采样、按视角建树和静态估值。自定义库存掩码、局部战术搜索和两手先验由 C++ 实现。两端只要求规则和可见信息一致，搜索结果可以不同。同步分析耗时较长时应在工作线程调用。

V1.0.1 另提供 `await think(view, { timeMs: 1000, cancelled: () => signal.aborted })`。每个约 6 毫秒的时间片在一次完整模拟后让出主线程，继续时沿用同一棵树和随机流。等待也计入整步用时，取消后返回 `null`。固定模拟数和种子时，`think`、`analyze` 与 V1.0.0 的 JS 策略输出相同的着法和统计。JS 报告的 `profile` 为 `jq2-js`，C++ 报告则标明实际策略。应用只将行动方可见的 `Observation` 或序列化后的单行协议发给搜索端。

`JQ2` 是空格分隔的十进制单行格式，末尾换行。没有底牌、真实局面哈希、内部随机状态或服务端棋谱对象。

```text
JQ2 flags quietLimit viewer turn quiet reason winner check
(square visibleType) × 32
moveCount (from to mover captured revealed capturedHidden check) × moveCount
```

- 棋格从黑方左上角的 0 开始，按 `行 × 9 + 列` 编到 89。ID 0 到 15 属黑方，16 到 31 属红方。每方最后一个 ID 是将帅。坐标或被吃 ID 为 `-1` 表示不在盘上或没有吃子。
- 颜色黑为 0，红为 1。无赢家、不可见棋种、关闭的将军提示均用 `-1`。车、马、象、士、炮、兵、将分别为 0 至 6。布尔量用 0 或 1。
- `flags` 从低位到高位依次为将军提示、明士自由、明象过河、单方长将判负。`reason` 从 0 到 9 依次为进行中、缺将、将死、困毙、长将、重复、只剩将帅、无吃上限、认输、协议和棋。

## 搜索流程

1. `BuildBelief` 先从双方库存中扣除当前视角已知的棋种。被对手暗吃的己方棋子即使已经离盘，也继续占用一个未知槽，避免从剩余库存反推出隐藏身份。首走只服从原位规则，因此合法行动对每个可行棋种的似然相同，看到翻出的身份后才更新分布。
2. `WorldSampler` 在普通情形用无放回抽样。有外部约束时用 `Constraints::allowed` 指定每个槽允许的棋种掩码。动态规划按剩余库存编码，共 `3⁵ × 6 = 1458` 个状态，按每个选择之后的可行分配数加权抽样。同样的计数用于计算边缘分布、期望、方差和联合熵。无解约束会被拒绝。
3. 每次模拟从根信念抽一个假设世界，`Simulation` 只向策略提供指定视角的观察和动作执行结果。节点按观察哈希和信念指纹合并。对手按自己的观察建树，不继承根棋手的私有约束。双方分别以自己的可见信息估值、回传，未完成的模拟不计入访问数。
4. 基础版用 UCT 和期望子力。战术版在根节点枚举可行首翻，检查已知明子的绝杀威胁。标准库存下还复用原 V2.2 的两手期望搜索作为衰减先验，只把按候选归并后的分数交给树。非根节点逐步增加可选着法，优先试吃子、将军等。历史排序使用颜色、起终点、明暗、是否吃子，未揭的真实身份不参与索引。
5. 局部 Alpha-Beta 使用明子行动、静态搜索、杀手着、历史排序和独立置换表。暗子仍按原位提供阻挡和威胁。存在未展开的揭子选择时保留静态估值，避免把省略的暗子应手误判成必败。局部评估沿用原版将帅安全、位置和子力特征，对暗子使用当前视角的平均期望。限制明士或明象的自定义规则退回期望子力评估。
6. 根节点优先选择已证明的胜着，避开已证明的败着，再按完成的访问次数选择，均值和排序分用于打破平局。只有所有有概率的首翻都满足条件，才会把暗子着法标成必胜或必败。未完成首轮时仍可返回合法候选。

| 选项 | 默认值 | 含义 |
| --- | --- | --- |
| `--ms` | 1000 | 单步毫秒预算，含预评估和搜索，预留最多 5 毫秒。进程启动和传输另计。 |
| `--iterations` | 0 | CLI 单独指定正数时关闭时间限制。C++ 固定次数须同时设置 `timeMs=0`。两个预算都为零时直接返回合法备选。 |
| `--seed` | 固定 | 控制模拟世界随机流。可复现实验请用相同编译版本、种子和固定迭代数。 |
| `--profile` | `tactical` | 选择入门 `basic`、进阶 `static` 或高级 `tactical`。档位只重置评估策略和局部深度参数，时间、模拟次数和随机种子独立设置。 |
| `--basic` | 关闭 | 开启后使用 M3 基础版。 |
| `--tree-depth`、`--max-nodes` | 16、4096 | 单次模拟路径上限与树存储上限。达到节点上限后复用现有树并在新叶估值。 |
| `--local-depth`、`--quiescence` | 1、2 | 叶节点明子搜索和吃子延伸手数。都为零时只做静态估值。 |
| `--exploration`、`--prior-weight`、`--risk` | 0.30、8、0 | 探索系数、先验强度、收益标准差惩罚。风险惩罚默认关闭。 |

`depth` 为模拟走过的最长路径，和 Alpha-Beta 的完整搜索深度没有直接换算关系。`mean` 为该行动在模拟中的平均收益，`deviation` 是标准差。`mateRisk` 为可检测到的立即败局或对方明子一步杀概率，不包含所有未来输棋的可能。`samples` 统计开始的模拟，`simulations` 只统计回传完成的模拟。`priorNodes`、`localNodes` 和信息集 `nodes` 分开统计。C++ 可用 `SearchConfig::cancelled` 取消搜索。

## 复测与归档

每步 1,000 毫秒的 48 对普通揭棋开局中，JQ2 V1.0.0 战术策略对经典 V2.2.0 取得 58 胜、5 和、33 负，得分 63.0%。短时预算下表现会发生变化，详见[基准说明与逐手记录](benchmarks/README.md)。引擎选择只作用于本机 AI 对战，保留原有联网房间服务和 JQ1 入口。

本模块的 `1.0.1` 独立于经典引擎 `2.2.0`。编译版本保存在 [release/jieqiv2](../jieqi-engine/release/jieqiv2/)，每版仅保留 `jieqiv2.mjs` 与 `jieqiv2-ai.exe`。旧引擎的目录和索引单独维护。

```powershell
npm run engine:release -- check jieqiv2
npm run engine:release -- check jieqi
```
