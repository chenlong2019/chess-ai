# 中国象棋客户端

这里是中国象棋的 Expo 客户端和网页端。对弈、复盘、棋谱和局域网房间位于本仓库，云端计算由独立的[调度服务和管理 API](https://203.195.197.183/git/xiangqi/chess-admin)提供。

## 文档导航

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
