Root Verification 优化与测试方案
专项编号： RV-01
目标版本： RV2
适用项目： 中国象棋 C++17 引擎
核心目标： 提高 1 秒思考预算下根节点最佳着法的可靠性，减少因搜索过程中最佳着法短暂变化而导致的中局决策失误。

本方案以现有 search.cpp 中的 Root Verification 实现为基础，采取小范围优化，不重写搜索框架，不同时修改 History、LMR、NNUE 和其他剪枝机制。
1. 项目目标与问题定义
1.1 当前问题
当前引擎已经实现 Root Verification，主要处理以下情况：
- 上一轮迭代搜索选择了着法 A。
- 新一轮迭代搜索选择了着法 B。
- B 暂时成为新的根节点最佳着法。
- 引擎对 A、B 进行独立验证。
- 根据验证结果决定是否接受 B。
现有机制能够降低搜索过程中最佳着法短暂变化带来的风险，但存在三个需要优化的问题：
编号	问题	影响
RV-01	浅层搜索也可能触发验证	浪费短时搜索预算
RV-02	缺少明确的总验证预算	验证可能挤占主搜索资源
RV-03	验证结果统计不够完整	无法准确判断验证是否真正有效

1.2 优化目标
本专项不以提高最大搜索深度为目标，而是改善以下能力：
1. 判断根节点最佳着法变化是否值得验证。
2. 在有限时间内完成高价值候选着法复查。
3. 避免验证过程过度消耗主搜索预算。
4. 验证未完成时，保留可靠的已完成搜索结果。
5. 用固定局面和配对对局验证实际棋力收益。
1.3 非目标
本专项不处理：
- 普通搜索树的整体优化。
- History 更新机制重构。
- NNUE 评估偏差修正。
- LMR、LMP 的参数优化。
- TT 结构和替换策略。
- 多线程搜索架构重写。

2. 现有 Root Verification 机制
2.1 当前执行流程
#chatgpt-mermaid-_r_3fk_{font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";font-size:16px;fill:rgb(13, 13, 13);}@keyframes edge-animation-frame{from{stroke-dashoffset:0;}}@keyframes dash{to{stroke-dashoffset:0;}}#chatgpt-mermaid-_r_3fk_ .edge-animation-slow{stroke-dasharray:9,5!important;stroke-dashoffset:900;animation:dash 50s linear infinite;stroke-linecap:round;}#chatgpt-mermaid-_r_3fk_ .edge-animation-fast{stroke-dasharray:9,5!important;stroke-dashoffset:900;animation:dash 20s linear infinite;stroke-linecap:round;}#chatgpt-mermaid-_r_3fk_ .error-icon{fill:rgb(243, 243, 243);}#chatgpt-mermaid-_r_3fk_ .error-text{fill:rgb(13, 13, 13);stroke:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ .edge-thickness-normal{stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ .edge-thickness-thick{stroke-width:3.5px;}#chatgpt-mermaid-_r_3fk_ .edge-pattern-solid{stroke-dasharray:0;}#chatgpt-mermaid-_r_3fk_ .edge-thickness-invisible{stroke-width:0;fill:none;}#chatgpt-mermaid-_r_3fk_ .edge-pattern-dashed{stroke-dasharray:3;}#chatgpt-mermaid-_r_3fk_ .edge-pattern-dotted{stroke-dasharray:2;}#chatgpt-mermaid-_r_3fk_ .marker{fill:rgb(143, 143, 143);stroke:rgb(143, 143, 143);}#chatgpt-mermaid-_r_3fk_ .marker.cross{stroke:rgb(143, 143, 143);}#chatgpt-mermaid-_r_3fk_ svg{font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";font-size:16px;}#chatgpt-mermaid-_r_3fk_ p{margin:0;}#chatgpt-mermaid-_r_3fk_ .label{font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";color:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ .cluster-label text{fill:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ .cluster-label span{color:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ .cluster-label span p{background-color:transparent;}#chatgpt-mermaid-_r_3fk_ .label text,#chatgpt-mermaid-_r_3fk_ span{fill:rgb(13, 13, 13);color:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ .node rect,#chatgpt-mermaid-_r_3fk_ .node circle,#chatgpt-mermaid-_r_3fk_ .node ellipse,#chatgpt-mermaid-_r_3fk_ .node polygon,#chatgpt-mermaid-_r_3fk_ .node path{fill:rgb(222, 234, 251);stroke:rgb(83, 154, 248);stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ .rough-node .label text,#chatgpt-mermaid-_r_3fk_ .node .label text,#chatgpt-mermaid-_r_3fk_ .image-shape .label,#chatgpt-mermaid-_r_3fk_ .icon-shape .label{text-anchor:middle;}#chatgpt-mermaid-_r_3fk_ .node .katex path{fill:#000;stroke:#000;stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ .rough-node .label,#chatgpt-mermaid-_r_3fk_ .node .label,#chatgpt-mermaid-_r_3fk_ .image-shape .label,#chatgpt-mermaid-_r_3fk_ .icon-shape .label{text-align:center;}#chatgpt-mermaid-_r_3fk_ .node.clickable{cursor:pointer;}#chatgpt-mermaid-_r_3fk_ .root .anchor path{fill:rgb(143, 143, 143)!important;stroke-width:0;stroke:rgb(143, 143, 143);}#chatgpt-mermaid-_r_3fk_ .arrowheadPath{fill:rgb(143, 143, 143);}#chatgpt-mermaid-_r_3fk_ .edgePath .path{stroke:rgb(143, 143, 143);stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ .flowchart-link{stroke:rgb(143, 143, 143);fill:none;}#chatgpt-mermaid-_r_3fk_ .edgeLabel{background-color:rgb(252, 252, 252);text-align:center;}#chatgpt-mermaid-_r_3fk_ .edgeLabel p{background-color:rgb(252, 252, 252);}#chatgpt-mermaid-_r_3fk_ .edgeLabel rect{opacity:0.5;background-color:rgb(252, 252, 252);fill:rgb(252, 252, 252);}#chatgpt-mermaid-_r_3fk_ .labelBkg{background-color:rgba(252, 252, 252, 0.5);}#chatgpt-mermaid-_r_3fk_ .cluster rect{fill:rgb(243, 243, 243);stroke:rgba(0, 0, 0, 0.1);stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ .cluster text{fill:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ .cluster span{color:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ div.mermaidTooltip{position:absolute;text-align:center;max-width:200px;padding:2px;font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";font-size:12px;background:rgb(243, 243, 243);border:1px solid rgba(0, 0, 0, 0.1);border-radius:2px;pointer-events:none;z-index:100;}#chatgpt-mermaid-_r_3fk_ .flowchartTitleText{text-anchor:middle;font-size:18px;fill:rgb(13, 13, 13);}#chatgpt-mermaid-_r_3fk_ rect.text{fill:none;stroke-width:0;}#chatgpt-mermaid-_r_3fk_ .icon-shape,#chatgpt-mermaid-_r_3fk_ .image-shape{background-color:rgb(252, 252, 252);text-align:center;}#chatgpt-mermaid-_r_3fk_ .icon-shape p,#chatgpt-mermaid-_r_3fk_ .image-shape p{background-color:rgb(252, 252, 252);padding:2px;}#chatgpt-mermaid-_r_3fk_ .icon-shape .label rect,#chatgpt-mermaid-_r_3fk_ .image-shape .label rect{opacity:0.5;background-color:rgb(252, 252, 252);fill:rgb(252, 252, 252);}#chatgpt-mermaid-_r_3fk_ .label-icon{display:inline-block;height:1em;overflow:visible;vertical-align:-0.125em;}#chatgpt-mermaid-_r_3fk_ .node .label-icon path{fill:currentColor;stroke:revert;stroke-width:revert;}#chatgpt-mermaid-_r_3fk_ .node .neo-node{stroke:rgb(83, 154, 248);}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].node rect,#chatgpt-mermaid-_r_3fk_ [data-look="neo"].cluster rect,#chatgpt-mermaid-_r_3fk_ [data-look="neo"].node polygon{stroke:url(#chatgpt-mermaid-_r_3fk_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].swimlane.cluster rect{filter:none;}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].node path{stroke:url(#chatgpt-mermaid-_r_3fk_-gradient);stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].node .outer-path{filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].node .neo-line path{stroke:rgb(83, 154, 248);filter:none;}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].node circle{stroke:url(#chatgpt-mermaid-_r_3fk_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].node circle .state-start{fill:#000000;}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].icon-shape .icon{fill:url(#chatgpt-mermaid-_r_3fk_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-_r_3fk_ [data-look="neo"].icon-shape .icon-neo path{stroke:url(#chatgpt-mermaid-_r_3fk_-gradient);filter:drop-shadow( 1px 2px 2px rgba(185,185,185,1));}#chatgpt-mermaid-_r_3fk_ .node text{font-size:14px;font-weight:600;letter-spacing:normal;fill:rgb(0, 79, 153);}#chatgpt-mermaid-_r_3fk_ .edgeLabels text{font-size:13px;font-weight:600;letter-spacing:-0.08px;fill:rgb(0, 79, 153);}#chatgpt-mermaid-_r_3fk_ .node tspan[font-weight="normal"],#chatgpt-mermaid-_r_3fk_ .edgeLabels tspan[font-weight="normal"]{font-weight:600;}#chatgpt-mermaid-_r_3fk_ .edgeLabel .label rect{opacity:1;rx:13px;ry:13px;fill:rgb(245, 250, 255);stroke:rgb(206, 219, 229);stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ .node rect,#chatgpt-mermaid-_r_3fk_ .node circle,#chatgpt-mermaid-_r_3fk_ .node ellipse,#chatgpt-mermaid-_r_3fk_ .node polygon,#chatgpt-mermaid-_r_3fk_ .node path{fill:rgb(229, 243, 255);stroke:rgba(0, 0, 0, 0.1);stroke-width:1px;}#chatgpt-mermaid-_r_3fk_ .node rect{rx:16px;ry:16px;}#chatgpt-mermaid-_r_3fk_ .mermaid-decision .label-container{fill:rgb(245, 250, 255);stroke:rgb(206, 219, 229);stroke-dasharray:2,2;}#chatgpt-mermaid-_r_3fk_ .edgePaths .flowchart-link{stroke:rgb(143, 143, 143);stroke-width:1px;stroke-linecap:round;stroke-linejoin:round;}#chatgpt-mermaid-_r_3fk_ .marker{fill:rgb(143, 143, 143);stroke:rgb(143, 143, 143);}#chatgpt-mermaid-_r_3fk_ :root{--mermaid-font-family:-apple-system-body,ui-sans-serif,-apple-system,system-ui,"Segoe UI",Helvetica,"Apple Color Emoji",Arial,sans-serif,"Segoe UI Emoji","Segoe UI Symbol";}开始根节点迭代加深完成当前深度搜索是否存在已完成的上一轮结果？发布当前结果最佳着法是否发生变化？是否满足验证启动条件？独立验证旧首选和新首选验证是否完成？保留上一轮已完成结果新首选是否通过验证？接受新首选继续下一轮搜索或结束否是否是否是否是是否





2.2 需要保留的现有设计
以下机制原则上不删除：
- 旧首选与新首选双候选验证。
- 候选着法限制搜索。
- 使用一致搜索深度和搜索参数进行比较。
- 验证未完成时暂缓发布未经确认的新结果。
- 记录验证耗时和节点数。
- 支持单线程及多线程搜索。
2.3 需要重新审查的行为
当前实现中存在一些特殊出口，例如：
- 最终目标深度。
- 连续两轮选择同一个新着法。
- 已证明的胜负结果。
这些出口可能绕过完整验证。

本次不直接删除这些特殊逻辑，而是要求逐一验证其合理性，特别是不能仅凭连续两层选择相同着法，就认定该着法已经获得充分验证。

3. RV2 总体设计
RV2 采用四个改造点：
编号	改造内容	优先级
RV2-01	增加最低验证深度	P0
RV2-02	增加总验证预算上限	P0
RV2-03	增加验证结果完整统计	P0
RV2-04	规范验证失败与结果发布策略	P0

3.1 最低验证深度
建议初始参数：
参数	初始值
rootVerifyMinDepth	5
最低剩余时间	100ms
验证开关	可配置

规则：
- 当前深度小于最低验证深度，不触发验证。
- 当前深度达到或超过最低验证深度，才考虑验证。
- 只有当前最佳着法与上一轮已完成最佳着法不同时，才进入后续判断。
最低深度不应成为永久固定值，后续根据不同时间控制进行测试。

实验候选：
- 4 层。
- 5 层。
- 6 层。
推荐初始值：5 层。
3.2 总验证预算上限
这是 RV2 最重要的改造。

当前动态剩余时间分配可能导致验证占用较多资源，因此增加整个验证过程的总预算。

建议：
\[
T_{verifyMax}=T_{move}\times R
\]

其中：
- \(T_{move}\)：当前步可用总思考时间。
- \(R\)：验证预算比例。
首轮实验设置：
配置	验证预算比例	1 秒预算下上限
RV2-A	5%	50ms
RV2-B	10%	100ms
RV2-C	15%	150ms

初始推荐采用 10%。

预算必须覆盖整个验证过程，而不是每个候选着法各自获得完整预算。

例如：
- 旧首选验证消耗 40ms。
- 新首选验证最多只能使用剩余 60ms。
- 不能再次获得 100ms。
3.3 验证时间管理
建议遵循以下规则：
1. 主搜索完成当前迭代后，计算剩余时间。
2. 判断是否达到最低启动条件。
3. 计算本轮验证预算。
4. 旧首选和新首选共享预算。
5. 每次验证前检查剩余预算。
6. 验证超时后立即停止。
7. 不允许验证过程突破总预算。
特别注意：

验证预算和主搜索剩余预算必须是两个不同概念。

主搜索剩余时间不能因为启动验证而被错误地重复计算。
3.4 候选验证顺序
建议保持两个候选的独立验证。

初始顺序：
1. 验证上一轮已完成的旧首选。
2. 验证当前新首选。
3. 对比双方验证结果。
但需要测试是否存在顺序偏差。

因为第一个候选可能消耗大部分预算，导致第二个候选无法完成。

建议在实验中比较：
- 旧首选优先。
- 新首选优先。
- 平均分配预算。
如果新首选验证经常因预算不足而无法完成，可以采用每个候选独立的子预算上限，但两者总和不得超过总验证预算。

4. 验证结果判定规则
4.1 验证结果分类
建议统一为以下状态：
状态	含义
NotRequired	不需要验证
SkippedDepth	深度不足
SkippedTime	剩余时间不足
Started	验证已启动
Completed	两个候选均完成验证
Partial	仅部分候选完成
Timeout	验证预算耗尽
Aborted	搜索取消或异常中断

不能简单地将 Partial、Timeout、Aborted 当成验证通过。
4.2 最佳着法接受规则
完整验证完成时：
- 比较两个候选的独立验证结果。
- 只有新首选经过验证后仍然优于旧首选，才接受新首选。
- 如果旧首选更优，保留旧首选。
- 如果分数相同，使用确定性规则处理，不应因搜索顺序随机改变结果。
需要注意：这里的分数必须使用一致的视角、深度和搜索窗口语义。
4.3 未完成验证的处理
情况	处理方式
未启动验证	按现有正常发布规则处理
旧首选完成，新首选未完成	保留旧首选
新首选完成，旧首选未完成	不接受未经公平比较的新首选
两者均未完成	保留上一轮完成结果
搜索取消	保留最后一个有效完成结果
验证完成	按验证结果更新根节点结果

这里的“保留旧首选”指保留上一轮已完成迭代的结果，而不是简单使用尚未完成验证的当前结果。
4.4 特殊出口处理
对以下逻辑单独审查：
- 连续两层选择相同着法。
- 最终目标深度。
- 已证明胜负的搜索结果。
建议原则：
- 连续两层选择相同着法只能作为降低验证优先级的证据，不能直接等价于完整验证。
- 最终目标深度不能因为是最后一层就自动绕过结果安全检查。
- 已证明胜负的结果可以使用独立的终局判定规则，但必须确认它来自有效、完整的搜索结果。

5. 诊断数据设计
本次只增加与 Root Verification 直接相关的数据。
5.1 基础统计
指标	说明
rootVerifyAttempts	验证启动次数
rootVerifyCompleted	完整验证次数
rootVerifyPartial	部分完成次数
rootVerifyTimeouts	验证超时次数
rootVerifySkippedDepth	因深度不足跳过次数
rootVerifySkippedTime	因时间不足跳过次数
rootVerifyNodes	验证总节点数
rootVerifyTimeMs	验证总耗时

5.2 候选着法统计
每次验证记录：
- 原始最佳着法。
- 新最佳着法。
- 原始搜索分数。
- 新最佳着法原始分数。
- 旧首选验证分数。
- 新首选验证分数。
- 旧首选验证深度。
- 新首选验证深度。
- 最终接受的着法。
- 验证前后是否改变选择。
5.3 资源利用统计
增加：
- 验证预算。
- 实际消耗。
- 剩余预算。
- 验证节点占总节点比例。
- 验证耗时占总耗时比例。
- 验证导致的主搜索深度变化。
其中：
\[
VerificationNodeRatio=
\frac{VerificationNodes}{TotalNodes}
\]

\[
VerificationTimeRatio=
\frac{VerificationTime}{TotalThinkTime}
\]

5.4 验证收益统计
建议新增：

rootVerifyChangedDecision

表示验证是否改变了原本的最佳着法。

但不能直接把这个指标理解为收益。

还需要统计：
- 被拒绝的新着法，在后续更深搜索中是否再次成为最佳着法。
- 被保留的旧着法，在更深搜索中是否继续保持优势。
- 验证后的选择是否在固定深度分析中得到支持。

6. 代码改造范围
建议仅修改以下位置：
文件 / 模块	改造内容
src/search.cpp	Root Verification 触发条件
src/search.cpp	验证预算计算
src/search.cpp	双候选验证执行
src/search.cpp	验证结果状态与发布逻辑
src/search.cpp	统计数据
src/ 现有选项定义位置	增加 RV2 参数
tests/	新增 Root Verification 测试

不建议为了这项优化增加独立的复杂模块。
6.1 参数设计
建议配置：
参数	默认值	说明
rootVerification	false（实验阶段）	总开关
rootVerifyMinDepth	5	最低启动深度
rootVerifyBudgetRatio	0.10	总验证预算比例
rootVerifyMinTimeMs	100	最低启动剩余时间
rootVerifyMaxTimeMs	150	验证预算绝对上限

计算：
\[
T_{verify}=
\min(T_{move}\times R,\ T_{max})
\]

但实际启动前还必须检查当前剩余时间是否足以完成验证。

如果预算计算结果过低，则直接跳过。
6.2 参数配置要求
所有参数都应支持通过现有引擎配置入口调整。

不要把 5 层、10%、150ms 等数值散落在搜索主循环中。

7. 测试方案
7.1 测试环境
所有 A/B 测试必须固定：
- 引擎版本。
- NNUE 权重。
- 搜索参数。
- TT 容量。
- 线程数。
- 硬件。
- 时间控制。
- 开局或测试局面。
单线程和多线程分开测试。
7.2 单元测试
编号	测试场景	预期结果
T01	深度低于最低验证深度	不触发验证
T02	深度达到最低验证深度	允许触发验证
T03	最佳着法未改变	不触发验证
T04	剩余时间不足	跳过验证
T05	验证预算计算	不超过总预算
T06	旧首选消耗部分预算	新首选只能使用剩余预算
T07	两个候选均完成	正常比较结果
T08	仅旧首选完成	不接受未完成的新首选
T09	仅新首选完成	不进行不公平比较
T10	两个候选均超时	保留旧结果
T11	搜索中断	不发布未完成验证结果
T12	连续两轮选择同一新着法	按约定特殊规则处理
T13	最终深度	不发生错误绕过
T14	已证明胜负	终局规则正常
T15	多线程搜索	不发生竞态或状态污染

7.3 固定局面测试集
建议准备 48～72 个局面。

分布建议：
类型	占比
普通中局	40%
进攻与防守转换	20%
子力接触与战术冲突	20%
根节点最佳着法容易变化	15%
典型残局	5%

每个局面都记录：
- FEN。
- 行棋方。
- 原始局面来源。
- 关键局面说明。
- 参考分析结果（如果有）。
不应只选择 Root Verification 容易发挥作用的局面，否则会产生选择偏差。

8. A/B 实验设计
8.1 第一阶段：验证开关对照
组别	配置	时间
A	Root Verification 关闭	1 秒
B	当前 RV1	1 秒
C	RV2，5% 预算	1 秒
D	RV2，10% 预算	1 秒
E	RV2，15% 预算	1 秒

辅助测试统一使用 2 秒和 5 秒。
8.2 第二阶段：最低深度对照
固定预算为 10%，测试：
组别	最低验证深度
A	4
B	5
C	6

比较：
- 验证次数。
- 验证耗时。
- 验证节点数。
- 最终深度。
- 最终着法。
- 重大失分局面数。
8.3 第三阶段：配对对局
选择表现最好的 RV2 参数与原始版本进行对局。

建议：
- 至少 200 局配对对局。
- 红黑双方交换先后。
- 相同开局。
- 相同时间控制。
- 固定线程数。
- 固定 NNUE。
如果结果差异不明显，应增加对局数量，而不是直接判断优化成功。

9. 结果分析指标
9.1 第一类：决策可靠性
指标	目标
中局重大失分率	尽可能下降
最佳着法误切换率	尽可能下降
验证后被后续搜索推翻比例	尽可能下降
1 秒与 5 秒关键着法差异	观察是否改善

9.2 第二类：资源效率
指标	目标
验证耗时占比	不超过预算
验证节点占比	不出现异常增长
完成深度	尽量保持原水平
总 Nodes	观察验证成本
NPS	不应明显下降

建议将 1 秒场景下验证耗时控制在 10% 左右，15% 作为第一轮实验的最高候选预算，而不是默认长期配置。
9.3 第三类：棋力
最终依据：
- 胜率。
- 败率。
- 和棋率。
- 中局重大失分。
- 配对对局结果。
不能把 BestMove 一致率提高直接当成棋力提高。

10. 验收标准
10.1 功能验收
- [ ] 最低验证深度有效。
- [ ] 总验证预算上限有效。
- [ ] 旧首选和新首选共享预算。
- [ ] 验证超时不会突破预算。
- [ ] 验证未完成时保留有效旧结果。
- [ ] 特殊出口均有明确处理规则。
- [ ] 验证统计数据完整。
- [ ] 单线程测试通过。
- [ ] 多线程测试通过。
- [ ] 原有搜索回归测试通过。
10.2 性能验收
- 1 秒预算下，验证时间不得超过配置上限。
- 不应出现明显 NPS 退化。
- 不应产生大量额外内存分配。
- 验证过程不得导致主搜索时间管理失控。
10.3 棋力验收
满足以下条件才考虑正式启用：
1. 固定局面集表现没有明显退化。
2. 1 秒中局重大失分有可重复的改善趋势。
3. 配对对局结果不低于原始版本。
4. 验证成本处于可接受范围。
5. 多次运行结果具有一致性。

11. 实施阶段划分
RV2.1：现有逻辑审查
- 梳理 verifyLeader()。
- 梳理 setRecheckBudget()。
- 梳理 shouldPublishIteration()。
- 检查所有特殊出口。
- 明确当前时间预算的实际计算方式。
交付：现有实现差异清单。
RV2.2：最低深度和总预算
- 增加最低验证深度。
- 增加总预算比例。
- 增加绝对预算上限。
- 实现两个候选共享预算。
- 处理验证中断。
交付：RV2 参数实现。
RV2.3：统计与测试
- 增加候选验证前后分数。
- 增加验证完成状态。
- 增加时间和节点消耗统计。
- 完成单元测试。
- 完成固定局面测试。
交付：RV2 诊断报告。
RV2.4：棋力对照
- 运行 1 秒、2 秒、5 秒 A/B。
- 运行配对对局。
- 对比重大失分。
- 确定推荐参数。
交付：RV2 棋力验证报告。

12. 最终实施决策
本专项第一轮采用以下实验基线：
参数	初始配置
Root Verification	开启实验开关
最低验证深度	5
验证预算比例	10%
验证预算绝对上限	150ms
最低剩余时间	100ms
主要测试时间	1 秒 / 步
辅助测试时间	2 秒、5 秒
主要验证模式	单线程
多线程验证	独立测试

最终原则：

Root Verification 不是越频繁越好，而是应该把有限的验证资源用在最值得怀疑的根节点决策变化上。

如果 RV2 能够减少短时中局误选，同时不明显降低有效搜索深度，就值得正式保留。

如果验证预算带来的收益不明显，则应停止继续扩展 Root Verification，将研发资源转向 LMR/LMP 关键着法保护。

13. 本方案执行后的交付物
1. 《Root Verification 现有实现审查报告》
2. 《RV2 参数与接口变更清单》
3. RV2 源码改造
4. Root Verification 单元测试
5. 固定局面 A/B 测试数据
6. 1 秒、2 秒、5 秒搜索性能报告
7. 配对对局棋力验证报告
8. 最终参数推荐及是否默认启用的决策
执行约束： 在完成 RV2 对照实验之前，不与 M1 History 重构合并开发，避免无法区分两项改造的实际收益。