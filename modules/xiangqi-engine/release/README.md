# 算法版本

每个版本目录只保存两个文件。JS 是独立的 ES 模块，C++ 是当前平台的命令行程序。源码由项目单独管理，归档不含构建目录、测试文件、外部模型或第三方 Pikafish。这里的程序供回归测试和新旧版本对弈使用，不会切换 App 或服务器正在使用的引擎。

| 棋种 | 版本目录 | JS | C++（Windows x64） |
| --- | --- | --- | --- |
| 象棋 | `modules/xiangqi-engine/release/xiangqi/vX.Y.Z/` | `xiangqi.mjs` | `chess-cpp.exe` |
| 揭棋 | `modules/jieqi-engine/release/vX.Y.Z/` | `jieqi.mjs` | `jieqi-ai.exe` |
| 揭棋信息集引擎 JQ2 | `modules/jieqi-engine/release/jieqiv2/vX.Y.Z/` | `jieqiv2.mjs` | `jieqiv2-ai.exe` |

象棋 `v0.9.0` 为从历史提交 `b6b91d0` 补编的归档编号，象棋和揭棋均以 `v1.0.0` 作为本次基线。各自的 `index.json` 记录变更说明、构建时间、平台和 SHA-256。`working-tree` 包括尚未提交的算法文件，`baseCommit` 仅表示构建时的 Git 起点。

## 大改前后

以下命令在项目根目录运行。操作象棋时将 `jieqi` 换成 `xiangqi`。操作[揭棋信息集引擎](../../jieqiv2-engine/README.md)时使用 `jieqiv2`。Windows 构建需要 Node.js 24、项目开发依赖、CMake、Ninja 和 MinGW-w64 的 C++17 编译器。

1. 动手前执行 `npm run engine:release -- checkpoint jieqi`。如果当前算法已归档，直接跳过。若有未归档的更改，先编译并按补丁号递增保存上一版。
2. 新算法验证通过后，执行 `npm run engine:release -- save jieqi 1.1.0 "改进揭子概率评估"`，版本号和说明按实际变更填写。即使只改动一端，也会重新构建两端。两端均通过开局走棋测试才写入新版本，拒绝覆盖旧版本。
3. 执行 `npm run engine:release -- check jieqi`，随后将新版本目录和对应的 `index.json` 与算法改动一起提交。

`npm run engine:release -- list` 列出版本，`npm run engine:release -- verify` 校验全部产物，`npm run engine:release -- check` 还会比对当前算法和各自最新版。以上命令由开发者或代码助手在大改时调用，普通开发构建不会自动新增版本。

## 试用历史版本

在项目根目录打开 PowerShell，无需重新编译即可测试象棋开局。把 `v1.0.0` 换成 `v0.9.0` 即可运行旧版。

```powershell
& .\modules\xiangqi-engine\release\xiangqi\v1.0.0\chess-cpp.exe search start red 3 0 1 --fixed-depth
```

象棋 JS 的 `chineseChessAI` 使用红方在下的棋盘，`canMove` 使用红方在上的棋盘。校验搜索着法时调用 `canMove(board.slice().reverse(), 9 - fy, fx, 9 - ty, tx)`。

揭棋的 JS 模块可直接用 Node.js 导入。`nativeInput` 可以把同一搜索局面编码成给 `jieqi-ai.exe --analyze` 的标准输入。

```powershell
node --input-type=module -e "import * as ai from './modules/jieqi-engine/release/v1.0.0/jieqi.mjs'; const p = ai.positionForAI(ai.createPublicGame()); console.log(ai.analyze(p).best)"
```
