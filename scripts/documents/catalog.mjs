// Publication is opt-in. An entry can select a reviewed excerpt by exact Markdown heading.
export const illustrations = {
  'room-entry.png': 'c2bc4b12b0ac0675f3a1f1004d3d4f33cac9cbcce011f1b3e69a80f1811cec02',
  'lan-rooms.png': 'b62d42a6b67d127addd6a42836bcd7eebcd83ae7fd3441bb12ad583aea2d4016',
};

export const catalog = [
  ['使用指南', [
    ['rooms', '联网对弈与房间', '查找房间、邀请棋友、拖动走棋、查看单步用时与 AI 托管。', 'admin/docs/rooms.md', { until: '本机验证' }],
    ['endgames', '本地残局库', '从一道练习开始，查看原谱、实战提示和同题测试。', 'docs/xiangqi-endgame-library.md', { until: '构建、复测与维护' }],
    ['console', '管理后台使用说明', '管理员登录、用户管理、任务控制以及操作记录。', 'docs/管理后台使用说明.md', { until: '实现和验证' }],
    ['scheduler-start', '调度平台接入指南', '提交第一个计算任务，接入执行器并了解资源限制。', 'admin/docs/scheduler.md', { until: '排查顺序' }],
  ]],
  ['产品设计', [
    ['requirements', '中国象棋 App 产品需求文档', '产品定位、目标用户、信息架构和核心对弈流程。', 'docs/改进文档/prd.md'],
    ['screens', '产品功能规格与页面设计', 'V1.0 范围、页面布局、状态与交互规范。', 'docs/改进文档/V1.0 产品功能规格与页面设计.md'],
    ['controls', '页面与按钮设计清单', '按页面核对按钮行为、弹窗与数据字段。', 'docs/改进文档/中国象棋APP_V1.0_页面与按钮设计清单.md'],
    ['multiplayer', '双人对弈产品与技术方案', '房间、棋钟、观战、掉线恢复与局域网对弈的原始方案。', 'docs/改进文档/局域网双人对弈/局域网双人对弈-PRD与技术方案.md'],
  ]],
  ['系统架构', [
    ['scheduler', '通用计算任务调度平台总体架构设计', '任务契约、队列调度、Worker 槽位、执行器与结果路由。', 'docs/通用计算任务调度平台总体架构设计_V1.0.md'],
    ['server', '中国象棋后台架构设计', '云端对弈的数据流、并发模型、复盘和资源分配。', 'docs/改进文档/服务端架构/后台架构设计.md'],
    ['migration', '后台 V1 开发与迁移方案', '兼容旧棋谱、云端批次与验收清单，按阶段梳理迁移。', 'docs/改进文档/服务端架构/V1开发与迁移方案.md', {
      until: '可复用的验证命令', omit: [['2. 建议目录与版本边界', '4. B 发布 · 可选的云端对弈'], ['P3　把单步推进从页面中分离', 'P4　批次接口与数据层']],
    }],
  ]],
  ['API 参考', [
    ['api-arena', '账号与云端对弈 API', '会话、个人资料、批次管理、对局进度与观战。', 'admin/contracts/arena-v1.openapi.yaml'],
    ['api-scheduler', '任务调度 API', '任务、队列、执行器、Worker 与资源查询。', 'admin/contracts/scheduler-v1.openapi.json'],
    ['api-rooms', '联网对弈 API 与 WebSocket', '房间查询、一次性连接票据、入座与棋谱读取。', 'admin/docs/rooms.md', { from: 'API 契约', until: '发布和回滚' }],
    ['api-admin', '管理后台 API', '管理会话、账号操作、任务控制和审计的请求约定。', 'admin/docs/admin-console.md', { from: '接口约定', until: '本地验收与扩展' }],
    ['arena-example', '云端对弈联调样例', '一份八手对局的请求、事件与棋谱数据样例。', 'admin/contracts/arena-v1.example.json'],
  ]],
  ['象棋引擎', [
    ['jieqi-ai', '揭棋 AI V2.2 算法架构、搜索技术与数学模型', '用开局与实战算例，说明揭子概率、全明攻防评估和限时搜索如何影响选着。', 'docs/jieqi-ai-v2.2.md', { until: '附录 源码索引与复现' }],
    ['cpp', 'C++ 对局服务', '引擎选择、搜索参数、HTTP 接口与深度提示。', 'docs/cpp-service.md'],
    ['tablebase', '精确残局表', '精确查表、着法回退、离线数据与建表流程。', 'docs/xiangqi-tablebase.md'],
    ['selfplay', '引擎自对弈训练', '训练流程、权重学习、候选版本和晋级标准。', 'docs/xiangqi-selfplay.md'],
    ['nnue', 'NNUE 评估', '网络结构、训练复现、教师标注与实战对照。', 'docs/xiangqi-nnue.md'],
    ['optimization', '引擎性能优化专项实施方案', '评估函数加速、性能瓶颈与分阶段优化。', 'docs/改进文档/# 中国象棋引擎性能优化专项实施方案 V1.md'],
    ['instrumentation', '搜索效率诊断与性能埋点', '采样、节点分类、剪枝与搜索指标定义。', 'docs/改进文档/# 中国象棋引擎搜索效率诊断与性能埋点实施规格.md'],
    ['root-verification', 'Root Verification 优化与测试方案', '根节点首选变化、验证预算和候选决策。', 'docs/改进文档/Root Verification 优化与测试方案.md'],
  ]],
  ['测试与评估', [
    ['scheduler-tests', '调度平台实施与本地验收', '功能覆盖、资源基线、并发压测与验收边界。', 'docs/调度平台V1.0实施与本地验收.md', { from: '实施范围', until: '复测命令' }],
    ['evaluation', '象棋 AI 评估方案与基线', '判定顺序、实测表现、优化优先级与设备复测。', 'docs/xiangqi-evaluation.md'],
    ['strength', '棋力基线与配对对弈', '错题回放、跨版本配对赛和样本说明。', 'docs/xiangqi-strength-baseline.md'],
    ['efficiency', '搜索效率基准 V1', '搜索耗时、阶段开关和对局回放。', 'docs/xiangqi-efficiency-v1.md'],
    ['metrics', '开局搜索指标采样', '按首着分组分析搜索预算与节点开销。', 'docs/xiangqi-search-metrics.md'],
    ['lmr', '开局评估加速与 LMR 分歧复核', '复查评估函数优化前后的选着差异。', 'docs/xiangqi-eval-lmr-review.md'],
    ['conversion', '残局兑现率对照', '固定深度和固定时间下的换色比赛记录。', 'docs/xiangqi-endgame-conversion.md'],
  ]],
];
