# 中国象棋解说

把整个 `xiangqi-commentary` 目录复制到别处也能运行。模块只读传入的棋局，不需要账号、项目源码、数据库或 React 环境。皮卡鱼负责计算评分和变化，模块用棋规核实着法并组织中文解说。没有大模型或语音服务依赖。

## 只传棋局，自动调用皮卡鱼

使用 Node.js 24。准备好可独立运行的 Pikafish 和匹配的 `pikafish.nnue`，把它们放在同一目录。用 `PIKAFISH_EXE` 指定可执行文件的完整路径，或让 `pikafish` 能从 `PATH` 启动。以下命令在本目录运行。

```powershell
$env:PIKAFISH_EXE = 'D:\games\Pikafish\src\pikafish.exe'
node --input-type=module -e "import {generateCommentary} from './pikafish.mjs'; console.log(await generateCommentary({moves:['h2e2','h9g7']}))"
```

在其他 `.mjs` 文件中调用时，按目录位置调整导入路径。

```js
import { generateCommentary, analyzeGame } from './xiangqi-commentary/pikafish.mjs';

// 标准开局，红方炮二平五，黑方马8进7。
const text = await generateCommentary({ moves: ['h2e2', 'h9g7'] });
console.log(text);

// 也可以直接传当前局面的 FEN，按需获取独立字段。
const fen = 'rnbakab1r/9/1c4nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 2 2';
const { summary, evaluation, depth, variation } = await analyzeGame(fen);
```

上例的解说会说明「黑方马8进7，护住中卒。红炮若吃卒，黑马可以吃回。」后续推荐会随搜索结果变化。仅传 FEN 时，解说从当前棋面出发，不推测上一手。

Node 入口每次启动一个独立皮卡鱼进程，取与 `bestmove` 对应的主变化前两手。第二个参数可指定 `{ executable, timeMs, signal }`。默认搜索 1000 毫秒，支持 50 到 60000 毫秒，启动和加载权重另计。传入 `AbortController.signal` 可以取消计算。引擎缺失、超时或返回非法着法会拒绝 Promise。已经终局时直接返回结果，无需启动引擎。

## 纯 TypeScript 调用

可在浏览器、移动端或 Node 中导入 `index.ts`。单传棋局即可同步生成棋面解说。如已有皮卡鱼的分析结果，可作为第二个参数传入。

```ts
import { generateCommentary, explainGame } from './xiangqi-commentary/index.ts';

const game = { moves: ['h2e2'] };
console.log(generateCommentary(game));
// 红方炮二平五，架起中炮，借红兵作炮架，瞄住黑方中卒。

const commentary = explainGame(game, {
  move: 'h9g7', reply: 'h0g2', depth: 18, cp: -14,
});
console.log(commentary.summary);    // 实战解说，隐藏推荐着法
console.log(commentary.variation);  // 黑方可走马8进7，护住中卒。……
```

`cp` 为最终局面**轮到走棋的一方**的评分，正数有利于该方。杀棋评分用有符号的 `matePlies` 代替 `cp`，单位为单方走一步。`reply` 可省略。模块逐手验证推荐和应着，非法建议不进入解说。局势标签按搜索深度和分值分档，不表示胜率。

## 棋局格式

| 输入 | 含义 |
| --- | --- |
| `fen` 字符串 | 当前棋面。`w` 或 `r` 表示红走，`b` 表示黑走。马和象支持 `N/B` 和 `H/E` 两套记法。 |
| `{ moves }` | 从标准初始局面依次执行 ICCS 坐标，如 `h2e2` 或 `H2-E2`。`a0` 是红方左下角。 |
| `{ fen, moves }` | 从指定起始局面开始走棋。`fen` 是执行这些着法**之前**的局面。 |
| `{ board, turn, moves? }` | `board` 是 10 行 9 列的数字数组，第一行是黑方底线。`turn` 为 `red` 或 `black`，表示起始行棋方。 |

数字棋盘用 `0` 表示空格，`1…7` 依次是红车、马、相、仕、帅、炮、兵，`8…14` 依次是黑车、马、象、士、将、炮、卒。输入不随屏幕翻转。非法摆放、行棋方和着法会抛出异常。

模块能识别绝杀、困毙和双方均无攻击子力。重复局面、长将长捉、限着和棋等裁决由执裁方提供。对象输入可带 `finish`，取值为 `mate`、`stalemate`、`draw`、`red-resigned`、`black-resigned` 或 `no-permitted-move`。调用方提供的终局结果优先。

`generateCommentary` 返回整段文字。`explainGame` 和 `analyzeGame` 返回 `text`、`summary`、`finished`，以及可选的 `previous`、`evaluation`、`depth`、`variation`。`previous` 单独保留倒数第二手，便于人机快棋时同时显示玩家和 AI 的着法。

## 对弈页与验证

对弈页通过外部适配器把当前棋局交给纯 TypeScript 入口，复用 Web 或 iOS 的皮卡鱼独立评分通道。评分与解说同开时共享同一局面的皮卡鱼搜索，默认 1000 毫秒，可由 `EXPO_PUBLIC_PIKAFISH_SCORE_MS` 覆盖。点「看变化」后再计算应着，沿用本局历史和禁着，实际棋盘保持不变。引擎不可用时仍显示能由棋面验证的内容。

复制到项目外后，在本目录运行 `node --test commentary.test.mjs`。设置 `PIKAFISH_EXE` 可同时运行真实引擎测试。项目根目录下的 `npm run commentary:test` 还会校验对弈适配和规则一致性。启动本机网页及皮卡鱼服务后，运行 `npm run verify:commentary` 可检查真实棋盘交互。浏览器测试在隔离会话内模拟登录状态，默认访问本机 8081 端口。
