# 中国象棋客户端

这里是中国象棋的 Expo 客户端和网页端。对弈、复盘、棋谱和局域网房间位于本仓库，云端计算由独立的[调度服务和管理 API](https://203.195.197.183/git/xiangqi/chess-admin)提供。

「联网对弈」位于 `/rooms`，使用现有游戏账号和 `chess-admin` 的房间 API。登录后可从房间列表申请执子或观战，也可输入六位房间号或打开邀请链接。房主批准、双方准备后，由房主开始对局。新建房间默认在大厅显示，约朋友时可以关闭「在房间列表中显示」。

轮到自己时可点选或拖动棋子；当前手仅剩 10 秒时棋盘中央会读秒且不拦截落子。点计时栏查看每手用时，房间右上角的扬声器控制本机音效，聊天支持发送表情。需要测试时，由房主在建房时开启「允许 AI 测试」：网页端调用线上 Pikafish，iOS 端默认使用本机 Pikafish 并可选择本机 C++/JS，每步最多 1000 毫秒且可调整。退出房间不会立即关闭房间，房主可在大厅回到原席位，也可在房间菜单手动解散自己创建的房间。每手用时和 AI 标记会保存在本机棋谱注解中。

网页使用当前站点，原生 App 使用与游戏登录相同的 `EXPO_PUBLIC_ARENA_ORIGIN`。本机联调可在后台运行 `npm run dev`，前端运行 `npm start -- --web`，再用两个独立浏览器会话打开 `http://127.0.0.1:8081/rooms`。只有 `/rooms/lan` 访客模式需要 `npm run rooms:serve` 和局域网服务地址。修改共享房间逻辑后，在后台运行 `npm run sync` 并重新构建。

## 文档导航

网页访问 `/docs`，App 从「我的 → 文档中心」进入，登录页也可直接阅读。这里的资料无需登录，管理操作仍须验证管理员身份。收录范围、来源和同步方法见[文档中心维护](docs/文档中心维护.md)。

从文档中心打开「接口文档」，或在本地打开 [API 在线调试](http://127.0.0.1:8081/docs/api)。可以搜索路径、参数和错误码，复制 HTTP 或 cURL 示例，网页还可导出 [OpenAPI 3.1 JSON](src/documents/generated/openapi.json)。初次使用可先试 [查询登录状态和资源上限](http://127.0.0.1:8081/docs/api?operation=getArenaCapabilities)。**调试连接当前服务，确认写请求会更改真实数据。**

| 想了解的内容 | 从这里开始 |
| --- | --- |
| 调度设计、资源分配与恢复 | [通用计算任务调度平台总体架构设计 V1.0](docs/通用计算任务调度平台总体架构设计_V1.0.md) |
| 运行本地环境、核对执行结果 | [调度平台实施与本地验收](docs/调度平台V1.0实施与本地验收.md) |
| 账号管理、停止任务与操作记录 | [网页和原生管理后台](docs/管理后台使用说明.md) |
| 接入调度 API | [后端接入说明](https://203.195.197.183/git/xiangqi/chess-admin/src/branch/main/docs/scheduler.md) · [OpenAPI 契约](https://203.195.197.183/git/xiangqi/chess-admin/src/branch/main/contracts/scheduler-v1.openapi.json) |
| 使用私有 Git 和备份仓库 | [开发与运维说明](https://203.195.197.183/git/xiangqi/chess-admin/src/branch/main/docs/private-git.md) |

## 本地开发

使用 Node.js 24 和 npm。在同一父目录下分别检出 `chess-games` 和 `chess-admin`，以便共享规则、发布脚本和跨仓库相对链接找到对应文件。在 `chess-games` 中运行以下命令。

```sh
npm ci
npx expo lint
npx tsc --noEmit
npx expo start
```

网页的 AI 对弈测试入口为 `/arena`，象棋管理后台入口为 `/admin`。新版 App 用管理员账号登录后直接打开原生后台，底部「管理」位于「棋谱」和「我的」之间。普通用户和游客看不到此入口。需要本地云端联调时，按[后端 README](https://203.195.197.183/git/xiangqi/chess-admin/src/branch/main/README.md)准备独立服务和引擎。

推送代码不会发布网页、迁移数据库或分发移动客户端。请将本机环境文件、管理员凭据和真实用户截图保留在工作区之外。
