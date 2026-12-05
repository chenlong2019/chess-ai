# C++ 对局服务

网页对局中，设置为「AI 电脑」的一方自动调用服务，收到合法着法后直接落子。默认玩家执红、C++ 执黑。双方都选 AI 时交替请求。页面以红方视角显示上一步评分及完成深度；对局设置控制每步用时和搜索线程。服务异常时保留棋盘，可点「重试 C++ 行棋」。

在 chess-games 目录运行 `npm run engine:serve`。默认读取相邻 chess-cpp 项目的 Release 可执行文件；可用 `CHESS_CPP_EXE` 指定其他构建。用 `npm run web` 启动页面。服务默认监听本机 8787 端口。

从局域网手机浏览器测试时，在启动服务前设置 `$env:CHESS_CPP_HOST='0.0.0.0'`，并通过同一台电脑的局域网 IP 访问网页。搜索在这台电脑上执行。端口可通过 `CHESS_CPP_PORT` 调整；网页端对应设置 `EXPO_PUBLIC_CHESS_CPP_URL` 并重启网页开发服务器。

## HTTP 接口

`GET /health` 返回引擎名称。向 `POST /api/search` 发送 JSON，必填字段为 `board` 和 `turn`。棋盘为 10 行、每行 9 列的数字数组，黑方底线在第 0 行，棋子编码与游戏相同。行棋方取 `red` 或 `black`。可选字段：

- `timeMs`：50 到 60000，默认 4500。
- `threads`：默认 `"auto"`，按服务进程可用逻辑处理器数量的一半向下取整，最少 1、最多 8。手动可请求 1–32；并发对局共享线程预算，可用处理器大于 1 时至少预留一个。实际启动的线程还受合法根着数量限制。
- `banned`：禁着键，每个键为起点格号乘以 90 加终点格号。
- `history`：最多 128 个十六进制局面哈希。页面发送当前禁着和近期历史。

成功响应包含 `move`、`score`、`depth`、`nodes`、`elapsedMs` 和 `threads`。着法编码依次为起点列、起点行、终点列、终点行，无合法着时为 null。接口分数从请求行棋方看。局面改变或暂停时，页面取消尚未完成的请求。

## 搜索日志

启动 `npm run engine:serve` 的终端会打印服务配置、请求编号和原生搜索输出。相同内容追加到项目目录的 `logs/chess-cpp.log`。从项目目录运行 `Get-Content .\logs\chess-cpp.log -Tail 20 -Wait` 可实时查看。开始行的 allocatedThreads 是服务预留数，结束行的 threads 是原生引擎实际启动数。
