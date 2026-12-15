# C++ 对局服务

在「偏好设置」或棋盘的「设置」中，找到「AI 引擎」，可以给红黑双方分别指定引擎。默认玩家执红，电脑执黑。选择会随偏好和当前对局保存。

- **自动（默认）** 优先使用 C++。设备缺少原生引擎、服务连接失败、搜索超时或着法不合法时，改用本地 JS。
- **C++ 引擎** 只用网页对弈服务或已集成的 iOS 原生引擎。不可用时保留棋盘并提示出错方，可点「重试 C++ 行棋」或「切换引擎」。
- **JS 引擎** 只用本地 JavaScript 搜索，跳过 C++ 服务和预搜。搜索失败时也保留棋盘，等待重试或切换。

要做换色比较，在「开始新局」中将双方设为「AI 电脑」，例如红方选 JS、黑方选 C++，再设置每步用时和 C++ 线程数。只要有一方指定引擎，双方就跳过预设开局和云库，从第一手开始搜索。可在「对局设置」的「AI 性能采样」查看近期各手的颜色、实际引擎、预算与用时。

双方引擎设置不同时，终局后点「换色再战」会交换引擎，从相同的初始盘面和先手另开一局，保留用时与线程设置。设置里的「互换引擎」只交换两方选择，应用后从当前局面继续。

在 chess-games 目录运行 `npm run engine:build` 和 `npm run engine:serve`。服务读取项目内 `modules/xiangqi-engine/build/release` 的可执行文件，可用 `CHESS_CPP_EXE` 指定兼容构建。用 `npm run web` 启动页面。服务默认监听 8787 端口，更新服务脚本后需重新启动服务进程。

从局域网手机浏览器测试时，在启动服务前设置 `$env:CHESS_CPP_HOST='0.0.0.0'`，并通过同一台电脑的局域网 IP 访问网页。搜索在这台电脑上执行。使用自定义端口时，将服务端 `CHESS_CPP_PORT` 和网页端 `EXPO_PUBLIC_CHESS_CPP_PORT` 设为同一端口，网页会沿用当前主机名。也可用 `EXPO_PUBLIC_CHESS_CPP_URL` 指定完整地址。

## 试用搜索改动

网页服务默认沿用原有搜索。启动服务前可设置 `CHESS_CPP_SEARCH_QUALITY`，对这个进程的 C++ 对局搜索和定深提示生效。选择 `cycleSearch` 单独试用循环搜索，选择 `all` 同时试用威胁排序、循环搜索与近分复核。也可用逗号组合 `threatOrdering`、`cycleSearch` 和 `tacticalVerification`。设置 `off` 或清除此环境变量并重启服务即可恢复原设置。

```powershell
npm run engine:build
$env:CHESS_CPP_SEARCH_QUALITY = 'cycleSearch'
npm run engine:serve
```

在另一终端运行 `(Invoke-RestMethod 'http://127.0.0.1:8787/health').searchQuality` 可查看请求启用的项目。空列表表示全部关闭。服务会拒绝拼错的配置和不支持指定开关的旧引擎。实际触发还取决于局面，例如循环搜索需要可逆历史，近分复核需要经典评估和发生首选变化。云库和精确残局图直接给出的结果不经过这些步骤。该设置不会改变本地 JS 或 iOS 原生引擎。详见[等时搜索实验](../play/benchmarks/search-quality-2026-12-14/report.md)。

## HTTP 接口

[本地残局库](xiangqi-endgame-library.md)在自动模式下先查内置表和已验证首着。普通谱着通过可选的 `endgameHint` 传入，编码与单个 `banned` 着法键相同，只参与合法根着排序。`blindTest: true` 用于棋力测试，强制单线程、独立置换表，关闭云库、根残局图和兑换求解，不允许同时传入谱着、精确表或定深提示。支持此协议的服务会在成功响应中回传 `blindTest: true`。

### 本机扩展残局表

先运行 `npm run engine:build`，再运行 `npm run tablebase:build`。默认只生成内置组合及其原表。`npm run tablebase:build -- --all --reuse --jobs 2` 可在已有结果上扩展到全部五子组合。全量生成需要约 3 GB 磁盘空间和较长计算时间。完成后启动或重启服务。默认数据目录为 `modules/xiangqi-engine/build/tablebases`，可设 `CHESS_TABLEBASE_DIR`。生成、校验、覆盖率和教师评分见[精确残局表](xiangqi-tablebase.md)。

- `GET /health` 返回 `tablebase` 和 `teacherHints`，分别表示是否检测到查表程序和基础表，以及启动时加载的教师候选数。具体子力组合在访问时核验。
- 自动对弈可设置 `tablebase: true`，最多五子，含将帅。使用真实的 `reversible` 历史，无禁着时优先访问本机扩展表。直接命中返回 `tablebase: { outcome, distance }`，`score` 为 `null`，`depth`、`nodes`、`threads` 均为 0。行棋方胜、和、负对应 `1`、`0`、`-1`。`distance` 表示到下一次保结果吃子或终局的半回合数，没有距离证明时为 `null`。
- 需要按实战历史复核的结果还包含 `tablebase.proofNodes`，等于本次 `nodes`，最多 2,048，`threads` 为 1。未能证明则继续正常流程。教师评分只在离线生成时使用。响应中出现 `teacherHint` 表示 C++ 普通搜索使用了这个四位坐标候选，实际选择看 `move`。教师不参与直接查表或规则证明。
- 缺表、损坏或查表超时可回退搜索。伪造的可逆历史、与当前棋盘不符的走法、盲测和查表混用等请求会被拒绝。旧的四子在线求解器仍可单独工作。

### 请求与响应

`GET /health` 返回引擎名称和服务的规则协议版本 `rulesVersion`。版本 2 支持连续未吃子计数和长将责任。向 `POST /api/search` 发送 JSON，必填字段为 `board` 和 `turn`。棋盘为 10 行、每行 9 列的数字数组，黑方底线在第 0 行，棋子编码与游戏相同。行棋方取 `red` 或 `black`。

- `timeMs` 的范围为 50 到 60000 毫秒，默认 5000。
- `threads`：默认 `"auto"`，按服务进程可用逻辑处理器数量的一半向下取整，最少 1、最多 8。手动可请求 1–32；并发对局共享线程预算，可用处理器大于 1 时至少预留一个。实际启动的线程还受合法根着数量限制。
- `banned`：禁着键，每个键为起点格号乘以 90 加终点格号。
- `history` 可包含最多 128 个近期局面哈希。
- `quietPlies` 是当前局面已经连续未吃子的半回合数，范围为 0–60。红黑各走一步共两个半回合，发生吃子时归零。达到 60 时优先裁决无合法着的负局，仍有合法着时判和。
- `reversible` 记录最近一次吃子之后的历史，包含起始盘面 `origin`、起始行棋方 `first` 和坐标着法数组 `moves`。网页对所有普通搜索与四子残局都发送这段历史。服务重放后校验当前盘面、行棋方和计数。相同盘面第三次出现时，双方责任相同判和；单方长将或长捉时约束责任方变着。只知道计数的调用方可以单独发送 `quietPlies`。

成功响应包含 `move`、`score`、`depth`、`nodes`、`elapsedMs` 和 `threads`。着法编码依次为起点列、起点行、终点列、终点行。终局的 `move` 为 null。双方都没有车、马、炮、兵卒时，轮走方有合法着即判和，返回 0 分。无合法着时轮走方判负。接口分数从请求行棋方看。局面改变或暂停时，页面取消尚未完成的请求。

普通搜索按需启动常驻 C++ 进程，最多同时处理两个请求。后续请求复用空闲进程时，可使用该进程置换表中保留的搜索结果。两个进程各有一张表。模型文件更新后，服务会在下一次使用对应进程前更换进程。客户端取消正在执行的搜索时，该进程退出，下次请求会按需补充。

## 中国象棋云库和本地 NNUE

网页版在「偏好设置」和棋盘的「设置」里提供「云库开局」「云库残局」两个独立开关，首次使用默认关闭。仅自动模式可用，自弈需要双方都选自动。开启后，电脑落子时由 C++ 对弈服务查询所选阶段的推荐着。以下 PowerShell 示例使用 v3 搜索出库局面。

```powershell
npm run engine:build
$env:CHESS_CPP_NNUE = (Resolve-Path 'modules/xiangqi-engine/models/xiangqi-v3.nnue').Path
npm run engine:serve
```

默认仅当请求指定云库阶段时，服务才通过 HTTP 查询官方接口。管理员可将 `CHESS_CPP_CHESSDB` 设为 `off` 禁止联网，或设为 `http`、`https` 指定协议并为旧客户端启用查库。2026 年 12 月 10 日本机实测官方 HTTPS 证书已过期，HTTP 可用。服务只发送当前盘面、走方和根禁着，使用 `learn=0`。可在 `/health` 查看 `chessdb` 和 `evaluator`。[云库 API](http://www.chessdb.cn/cloudbook_api.html)

| 局面 | 网页服务处理 |
| --- | --- |
| 盘面最多四子，含将帅 | 优先本地精确残局图 |
| 已走 0–14 个半回合，双方车马炮合计至少六个 | 查云库开局推荐着 |
| 五子及以上，双方车马炮合计不足六个 | 只接受云库 DTM 残局库直接推荐的单一着法 |
| 其他局面、云库未命中或仅给待算候选 | 用本地引擎及所配评估器搜索 |

网页传入 `ply`（自起始局面已走的半回合数）。选中的阶段与局面匹配时，还会发送 `cloudBook:"opening"` 或 `cloudBook:"endgame"`。缺少 `ply` 时跳过开局查库，`book:false` 对两类云库均生效。命中时响应的 `book` 为 `chessdb-opening` 或 `chessdb-endgame`，`score` 为 null，`depth`、`nodes` 和 `threads` 均为 0。网页候选着法面板显示本次着法的云库来源。

查库及本地校验共用每着预算的五分之一，最多 1 秒。未命中时将剩余时间交回本地引擎。网络错误后 30 秒内跳过新的联网查询。合法推荐可缓存 5 分钟，每次使用都用当前可逆历史复核。遇到重复、长将长捉禁着、临近连续 60 个半回合未吃子等情况，交给本地搜索。云库残局采用亚洲规则，使用库着时仅报告着法及来源。[云库棋规与排序说明](http://www.chessdb.cn/cloudbook_info.html)

通用比赛脚本 `scripts/learning/arena.mjs` 的 v2、v3 计划可单独设置 `players.a.chessdb`、`players.b.chessdb` 为 `"https"` 或 `"http"`。未设置的选手全程使用本地引擎。云库跟随选手续行换色，比赛会在 JSON 和 PGN 中记录云库来源。可用同一选手的 `nnue` 字段指定出库后使用的模型。

### iOS 对局设置

iOS 的「偏好设置」和棋盘内的「设置」都有「云库开局」「云库残局」两个独立开关，首次使用默认关闭。仅自动模式可用，自弈需要双方都选自动。开启后，电脑落子时直接查询所选阶段的中国象棋云库。着法通过本地盘面、禁着和可逆历史校验后才会采用。未命中或超时时用剩余预算在本机选着。「提示」继续按深度搜索。

当前官方 HTTPS 证书过期，iOS 构建只为 `www.chessdb.cn` 配置 HTTP 例外。这个原生网络配置随新的 iOS 安装包生效。

## 人机对弈的深度提示

在人机对弈中点击「提示」或打开「走法提示」，会在玩家回合按电脑一方的引擎设置逐层计算推荐着法。指定 JS 时只用本地 JavaScript 搜索，上限 32 层。指定 C++ 时如无法提供提示会显示错误。自动模式在 C++ 不支持深度提示时使用 JS。棋谱复盘的引擎分析仍使用 C++。

网页使用 C++ 提示时，通过 `GET /health` 确认 `hintMaxDepth` 为 64 后，向 `POST /api/search` 发送 `hintDepth`（1–64）、禁着及可逆历史。新版 iOS 原生引擎同样支持 64 层。提示搜索跳过云库，`proven: true` 表示引擎已提前确定结果。玩家每次看到的层数来自上一次完整迭代。走棋、暂停或离开棋盘会取消请求。

## 搜索日志

启动 `npm run engine:serve` 的终端会打印服务配置、请求编号和原生搜索输出。相同内容追加到项目目录的 `logs/chess-cpp.log`。从项目目录运行 `Get-Content .\logs\chess-cpp.log -Tail 20 -Wait` 可实时查看。开始行的 allocatedThreads 是服务预留数，结束行的 threads 是原生引擎实际启动数。
