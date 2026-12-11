"""Aggregate the search-diagnostics benchmark without treating retries as lost work."""
from collections import Counter, defaultdict
from statistics import median

from b0_benchmark import FACTORIAL, SWITCHES, read_json, records, write_json


def distribution(values):
    xs = sorted(values)
    def quantile(fraction):
        index = (len(xs)-1)*fraction
        lo = int(index)
        return xs[lo] + (index-lo)*(xs[min(lo+1,len(xs)-1)]-xs[lo])
    return dict(median=median(xs),p10=quantile(.10),p90=quantile(.90))


def instrument_overhead(rows):
    sums = defaultdict(Counter)
    original_precision = defaultdict(Counter)
    pvs = defaultdict(dict)
    for row in rows:
        name = row["version"]+"-"+row["mode"]
        # The legacy CLI reports integer milliseconds. Quantize both binaries alike.
        sums[name][row["repeat"]] += int(row["result"]["elapsedMs"])
        original_precision[name][row["repeat"]] += row["result"]["elapsedMs"]
        if row["mode"] in ("lite","deep"):
            pvs[row["id"],row["repeat"]][row["mode"]] = row["result"]["pv"]
    if any(pv["lite"]!=pv["deep"] for pv in pvs.values()):
        raise ValueError("lite/deep diagnostic PV prefix differs")
    baseline = sums["baseline-off"]
    return {name:dict(totalMs=distribution(values.values()), nativeMs=distribution(original_precision[name].values()),
                      pairedOverBaselinePct=distribution(100*(ms/baseline[i]-1) for i,ms in values.items()),
                      samples=dict(values)) for name,values in sums.items()}


def summarize_diagnostics(reports):
    scalar = Counter()
    arrays = {}
    repeated = Counter()
    for r in reports:
        report = r["diagnostics"]
        for k,v in report["counters"].items():
            if isinstance(v,list):
                dst = arrays.setdefault(k,[0]*len(v))
                for i,n in enumerate(v):
                    dst[i]+=n
            elif v is not None:
                scalar[k]+=v
        for key in ("aspirationResearch","aspirationResearchNodes","rootVerificationAttempts","rootVerificationNodes"):
            repeated[key]+=report["research"][key]
    return dict(scalar),arrays,dict(repeated)


def check_reports(rows, experiment=None):
    checked = 0
    ids = set()
    for row in rows:
        if "diagnostics" not in row:
            continue
        r=row["diagnostics"]
        if r["schemaVersion"]!=1 or (experiment is not None and r["experimentId"]!=experiment):
            raise ValueError(f"schema or experiment mismatch on {r['runId']}")
        checked+=1
        if r["runId"] in ids:
            raise ValueError("duplicate diagnostic run ID")
        ids.add(r["runId"])
        if r["result"].get("rootGraphSolved"):
            if r["nodes"]["graphPositions"]!=r["result"]["nodes"]:
                raise ValueError("invalid root graph accounting")
            continue
        total = r["result"]["nodes"]
        if r["result"]["seldepth"] < max((w["seldepth"] for w in r["workers"]), default=0):
            raise ValueError(f"reported seldepth below worker maximum for {r['runId']}")
        if (r["nodes"]["qsearch"]+r["nodes"]["mainSearch"] != total or
                sum(w["nodes"] for w in r["workers"])!=total or
                sum(i["nodesDelta"] for i in r["iterations"])!=total):
            raise ValueError(f"node accounting mismatch for {r['runId']}")
        if r["build"]["profileMode"]=="deep":
            counters=r["counters"]
            for count,depth,gap in (
                ("futilityPrunes","futilityPruneDepth","futilityPruneAlphaGap"),
                ("reverseFutilityPrunes","reverseFutilityPruneDepth","reverseFutilityPruneBetaGap"),
                ("razorAttempts","razorAttemptDepth","razorAttemptAlphaGap"),
                ("razorCuts","razorCutDepth","razorCutAlphaGap"),
            ):
                if sum(counters[depth])!=counters[count] or sum(counters[gap])!=counters[count]:
                    raise ValueError(f"pruning histogram mismatch: {r['runId']} {count}")
        previous = 0
        for i in r["iterations"]:
            if previous+i["nodesDelta"]!=i["nodes"]:
                raise ValueError("inconsistent iteration prefix")
            previous=i["nodes"]
        for name,val in r["counters"].items():
            if val is None or name.endswith("Us"):
                continue
            parts=[w["counters"][name] for w in r["workers"]]
            actual=[sum(z) for z in zip(*parts)] if parts and isinstance(val,list) else sum(parts)
            if not parts and isinstance(val,list):
                actual=[0]*len(val)
            if actual!=val:
                raise ValueError(f"counter {name} not reconciled for {r['runId']}")
    return checked


def quality(picks,reference):
    """Pair each arm with both-on at identical root, budget and repetition."""
    by_key=defaultdict(dict)
    for r in picks:
        key=(r["id"],r["repeat"],r["options"].get("ms",0))
        by_key[key][r["arm"]]=r["result"]["bestMove"]
    arms=sorted({arm for v in by_key.values() for arm in v})
    report={}
    for arm in arms:
        matched=0
        cp=[]
        excluded=Counter()
        examples=[]
        for (key,i,ms),moves in by_key.items():
            if arm not in moves or "both" not in moves:
                continue
            a,b=moves[arm],moves["both"]
            if a==b:
                matched+=1
                cp.append(0)
                continue
            left,right=(reference[key][m] for m in (a,b))
            if "unusable" in left or "unusable" in right:
                excluded["ruleOrBound"]+=1
            elif left["unit"]!="cp" or right["unit"]!="cp":
                excluded["mate"]+=1
                examples.append(dict(id=key,repeat=i,budget=ms,candidate=a,baseline=b,
                                     candidateScore=[left["unit"],left["value"]],
                                     baselineScore=[right["unit"],right["value"]]))
            else:
                delta=left["value"]-right["value"]
                cp.append(delta)
                examples.append(dict(id=key,repeat=i,budget=ms,candidate=a,baseline=b,deltaCp=delta))
        report[arm]=dict(sameMove=matched,usable=len(cp),excluded=dict(excluded),
                         meanCp=sum(cp)/len(cp) if cp else None,disagreements=examples)
    return report


def render(folder,positions):
    meta = read_json(folder/"manifest.json")
    overhead=list(records(folder,("overhead",)))
    matrix=list(records(folder,("matrix",)))
    budget=list(records(folder,("budgets",)))
    timed=list(records(folder,("timed",)))
    proof=read_json(folder/"reference.json")
    refs=proof["forcedScores"]
    reconciliation = check_reports([*overhead,*matrix,*budget,*timed], meta["experimentId"])
    costs=instrument_overhead(overhead)
    tests={}
    depth_picks=[]
    node_picks=[]
    for arm in SWITCHES:
        sr=[r for r in matrix if r["arm"]==arm and r["mode"]=="off"]
        depth_picks.extend(r for r in sr if r["repeat"]==0)
        node_picks.extend(r for r in budget if r["part"]=="budget" and r["mode"]=="off" and r["arm"]==arm)
        msec=defaultdict(int)
        nodes=0
        signatures={}
        for r in sr:
            v=r["result"]
            sig=(v["bestMove"],v["score"],v["nodes"],v["completedDepth"],v["proven"])
            if signatures.setdefault(r["id"],sig)!=sig:
                raise ValueError("fixed-depth repeat changed result")
            msec[r["repeat"]]+=v["elapsedMs"]
            if r["repeat"]==0:
                nodes+=v["nodes"]
        diag=[r for r in matrix if r["arm"]==arm and r["mode"]=="lite"]
        counters,arrays,root=summarize_diagnostics(diag)
        tests[arm]=dict(nodes=nodes,elapsedMs=distribution(msec.values()),
                        npsAtMedianTime=round(nodes*1000/median(msec.values())),
                        counters=counters,arrays=arrays,root=root)
    single = [r for r in timed if r["options"].get("threads",1)==1]
    dual = [r for r in timed if r["options"].get("threads",1)==2]
    single200 = [r for r in single if r["options"]["ms"]==200]
    q=dict(fixedDepth=quality(depth_picks,refs),fixedNodes=quality(node_picks,refs),
           fixedTime200=quality(single200,refs), fixedTime200Dual=quality(dual,refs))
    equal_time={}
    for arm in FACTORIAL:
        s = [r for r in single200 if r["arm"]==arm]
        d = [r for r in dual if r["arm"]==arm]
        pairs = [{**r,"arm":label} for label,rows in (("both",s),("dual",d)) for r in rows]
        equal_time[arm] = dict(quality=quality(pairs,refs)["dual"],
                               nodes=[sum(r["result"]["nodes"] for r in rows) for rows in (s,d)],
                               depth=[distribution(r["result"]["completedDepth"] for r in rows) for rows in (s,d)])
    time_bands={}
    for ms in (50,100,200,500,1000):
        subset=[r for r in single if r["options"]["ms"]==ms and r["arm"]=="both"]
        time_bands[ms]={k:distribution(r["result"][k] for r in subset)
                        for k in ("completedDepth","nodes","elapsedMs")}
        per_root = defaultdict(list)
        for row in subset:
            per_root[row["id"]].append(row["result"])
        time_bands[ms]["perRootStability"] = {
            key:dict(moveFrequency=dict(Counter(r["bestMove"] for r in trials)),
                     score=distribution(r["score"] for r in trials)) for key,trials in per_root.items()}
    # Reconstruct actual searched rank for the final accepted root iteration,
    # retaining the first search rank for that move on each worker.
    ranking={}
    for key,teacher_moves in proof["multiPvDepth7TeacherOrder"].items():
        r=next(rec["diagnostics"] for rec in budget if rec["id"]==key and rec["part"]=="workers"
               and rec["options"]["threads"]==1 and rec["mode"]=="deep")
        completed=next(i for i in reversed(r["iterations"]) if i["completed"])
        roots=[item for w in r["workers"] for item in w["roots"] if item["depth"]==completed["depth"]]
        final_attempt=max((x["attempt"] for x in roots),default=0)
        order={}
        for root in roots:
            if root["attempt"]==final_attempt:
                order.setdefault(root["move"],root["rank"])
        reference_move=teacher_moves[0]
        ranking[key]=dict(referenceBest=reference_move,teacherOrder=teacher_moves,
                          referenceBestSearchOrderingRank=order.get(reference_move),
                          picked=r["result"]["bestMove"],pickedReferenceRank=teacher_moves.index(r["result"]["bestMove"])+1,
                          searchOrder=order)
    stages=Counter(r["category"] for r in positions)
    result=dict(overhead=costs,depth6=tests,decisionQuality=q,timedBaseline=time_bands,
                exactRootReferenceRank=ranking,diagnosticRowsChecked=reconciliation)
    b=tests["both"]; root=b["root"]; nodes=b["nodes"]
    # The optional deep observation, on the identical tree, supplies counters
    # omitted in Lite. Recorded zeros and unavailable measurements stay distinct.
    deep = [r for r in matrix if r["mode"]=="deep" and r["arm"]=="both"]
    c,deep_arrays,_=summarize_diagnostics(deep)
    result["depth6DeepCounters"] = c
    result["depth6DeepHistograms"] = deep_arrays
    prev_nodes = final_nodes = asp_attempt = verify_complete = 0
    aspiration_us = verification_us = 0
    for row in deep:
        iterations = row["diagnostics"]["iterations"]
        accepted = [i for i in iterations if i["completed"]]
        if accepted:
            prev_nodes += accepted[-1]["nodes"]-accepted[-1]["nodesDelta"]
            final_nodes += accepted[-1]["nodesDelta"]
        asp_attempt += sum(i["aspiration"]["attempts"] for i in iterations)
        verify_complete += sum(i["rootVerification"]["completed"] for i in iterations)
        aspiration_us += sum(i["aspiration"]["researchUs"] for i in iterations)
        verification_us += sum(i["rootVerification"]["elapsedUs"] for i in iterations)
    result["iterations"] = dict(priorNodes=prev_nodes, lastCompletedDelta=final_nodes,
                                aspirationAttempts=asp_attempt, rootVerificationsCompleted=verify_complete,
                                aspirationResearchUs=aspiration_us, rootVerificationUs=verification_us)
    parallel = {}
    for mode in ("off", "lite", "deep"):
        paired = {n:{r["id"]:r["result"] for r in budget if r["part"]=="workers" and r["mode"]==mode
                     and r["options"]["threads"]==n} for n in (1,2)}
        parallel[mode] = dict(
            nodes=[sum(r["nodes"] for r in paired[n].values()) for n in (1,2)],
            elapsedMs=[sum(r["elapsedMs"] for r in paired[n].values()) for n in (1,2)],
            sameMove=sum(r["bestMove"]==paired[2][key]["bestMove"] for key,r in paired[1].items()),
            roots=len(paired[1]))
    result["workerComparison"] = parallel
    result["equalTimeWorkerComparison"] = equal_time
    singular = [r for r in budget if r["part"]=="budget" and r["mode"]=="lite"
                and r["diagnostics"]["counters"]["singularVerifications"]]
    result["singularVerificationSamples"] = [
        dict(id=r["id"],arm=r["arm"],depth=r["result"]["completedDepth"],
             **{k:v for k,v in r["diagnostics"]["counters"].items() if k.startswith("singular")}) for r in singular]
    write_json(folder/"summary.json",result)
    def pct(num,den):
        return f"{num/den:.2%}" if den else "—"
    def dist(v):
        return f"{v['median']:.1f} [{v['p10']:.1f}, {v['p90']:.1f}]"
    lines=[
        "# B0 中国象棋搜索效率基线",
        "",
        f"实验 `{meta['experimentId']}` 使用 {len(positions)} 个固定局面，五轮固定深度与十轮固定时间对照。"
        f"固定集合按开局、中局、复杂战术、多炮、车马残局、少子和杀防分组，数量依次为 "
        + "、".join(str(stages[k]) for k in ("opening","middlegame","tactical","cannon","rook-horse","sparse","mate"))+"。",
        "",
        "## 1　环境与诊断开销",
        "",
        f"{meta['os']}，{meta['processor']}，{meta['logicalProcessors']} 个逻辑核。"
        f"引擎基于 `{meta['commit'][:12]}` 的工作区，以 {deep[0]['diagnostics']['build']['compiler']} Release 构建，使用经典评估。"
        "主矩阵关闭残局根证明图和交换探测，每次从冷置换表启动。"
        f"单线程进程固定到亲和掩码 `{meta['affinity'] & -meta['affinity']:#x}`，双线程使用 `{meta['affinity']:#x}`。"
        "两版二进制及语料哈希随附于实验清单。[实验清单](manifest.json)",
        "",
        "14 个均衡起点最多搜 7 层，各模式先预热，再轮换原版、更新版无诊断、Lite 和 Deep 的运行顺序。"
        "原版和 Off 只输出整毫秒，Lite/Deep 内部按微秒计。为保证同口径，下表逐局向下取整为毫秒再求和。"
        "引擎耗时不含启动进程、打印和解析。方括号为七轮整组用时的 P10 和 P90。",
        "",
        "| 模式 | 中位数 [P10, P90]，ms | 相对原版的配对用时变化中位数 |",
        "| --- | ---: | ---: |",
    ]
    for name in ("baseline-off","candidate-off","candidate-lite","candidate-deep"):
        lines.append(f"| {name} | {dist(costs[name]['totalMs'])} | {costs[name]['pairedOverBaselinePct']['median']:+.2f}% |")
    overhead_pct=100*(costs["candidate-lite"]["totalMs"]["median"]/costs["baseline-off"]["totalMs"]["median"]-1)
    native = costs["candidate-lite"]["nativeMs"]["median"]
    raw_change = 100*(native/costs["baseline-off"]["nativeMs"]["median"]-1)
    raw_change_off = 100*(native/costs["candidate-off"]["nativeMs"]["median"]-1)
    lite_vs_off = 100*(costs["candidate-lite"]["totalMs"]["median"]/costs["candidate-off"]["totalMs"]["median"]-1)
    lines.extend(["",f"按七轮耗时中位数，Lite 相对原版为 **{overhead_pct:+.2f}%**，"
                  +("达到" if overhead_pct<=2 else "超过")+"预设的 2% 耗时开销要求。"
                  f"相对新版 Off 为 {lite_vs_off:+.2f}%。若直接保留 Lite 的原始精度，其整组中位数为 {native:.3f} ms，"
                  f"相对只输出整毫秒的原版为 {raw_change:+.2f}%，相对新版 Off 为 {raw_change_off:+.2f}%。每个根截去的尾数小于 1 ms。"
                  f"Lite 和 Deep 的首选、分数、完成深度、节点、证明状态与原版相同，二者的可验证 PV 前缀相同。"
                  f"原版没有导出完整 PV。已复核 {reconciliation} 份诊断报告的全局、线程和迭代节点账目。"])
    parity_file = folder/"parity.json"
    if parity_file.exists():
        parity = read_json(parity_file)
        if parity["engine"]!=meta["binarySha256"] or parity["baseline"]!=meta["baselineSha256"]:
            raise ValueError("parity report uses different binaries")
        lines.extend(["",f"另以未插桩二进制复核深 6 的经典评估 {parity['classical']['positions']} 根，"
                      f"以及项目可选 `{parity['nnue']['weights']}` 的 {parity['nnue']['positions']} 根，五项可比结果逐根相同。"
                      "完整诊断选项的 PV 在 Lite 和 Deep 间逐着相同。[一致性验收数据](parity.json)"])
    lines.extend([
                  "","## 2　固定深度搜索与机制对照","",
                  "同一 48 个局面、单线程、最多 6 层。下表的 NPS 来自关闭诊断的普通构建。节点包含主搜索和静态搜索。"
                  "裁判分差按原行棋方计，正数表示该配置选着的平均分更高，同着计零。","",
                  "| 设置 | 节点总数 | 耗时中位 [P10, P90]，ms | NPS | 与全开同着 | 可用裁判根 | 相对全开，cp |",
                  "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"])
    for arm,v in tests.items():
        qq=q["fixedDepth"][arm]
        lines.append(f"| {arm} | {v['nodes']:,} | {dist(v['elapsedMs'])} | {v['npsAtMedianTime']:,} | "
                     f"{qq['sameMove']} | {qq['usable']} | {qq['meanCp']:+.2f} |")
    lines.extend(["",f"全开时主搜索 {c['mainNodes']:,} 节点，静态搜索 {c['qNodes']:,} 节点"
                  f"（{pct(c['qNodes'],nodes)}）。主搜索宽窗 / 窄窗为 {c['pvNodes']:,} / {c['nonPvNodes']:,}。"
                  f"每个展开主节点平均生成 {c['generatedMainMoves']/c['expandedMain']:.2f} 个着法，"
                  f"实际搜索 {c['searchedMainMoves']/c['expandedMain']:.2f} 个。"
                  "节点以入口窗口宽度分类。按剩余深度统计的主搜索节点为 "
                  + "、".join(f"{d} 层 {n:,}" for d,n in enumerate(deep_arrays["mainDepth"]) if n)+"。",
                  "", "七种局面各取一例，固定深 7，在同一组根上各运行一次。双线程共享搜索状态，调度会影响树形。","",
                  "| 模式 | 单 / 双线程节点 | 单 / 双线程合计耗时，ms | 双线程同着数 |",
                  "| --- | ---: | ---: | ---: |"])
    for mode,w in parallel.items():
        lines.append(f"| {mode} | {w['nodes'][0]:,} / {w['nodes'][1]:,} | "
                     f"{w['elapsedMs'][0]:.1f} / {w['elapsedMs'][1]:.1f} | {w['sameMove']}/{w['roots']} |")
    lines.extend([
                  "","## 3　排序质量","",
                  f"主搜索的首着截断贡献率为 {pct(c['firstMoveCutoffs'],c['cutoffs'])}，"
                  f"首着实际成功率为 {pct(c['firstMoveCutoffs'],c['expandedMain'])}，"
                  f"二者分母分别为 {c['cutoffs']:,} 个截断和 {c['expandedMain']:,} 个实际搜索着法的节点。"
                  f"平均截断排名 {c['cutoffRankSum']/max(c['cutoffs'],1):.2f}。"
                  f"TT 着、Killer 着和静着的实际截断率分别为 "
                  f"{pct(c['ttMoveCutoffs'],c['ttMoveSearches'])}、{pct(c['killerCutoffs'],c['killerSearches'])}、"
                  f"{pct(c['quietCutoffs'],c['quietSearches'])}。","",
                  "排序来源、TT 深度和界限拒绝取自同批 48 个根的 Deep 计数，该模式只用于机制分析。"
                  "另选预先固定的战术及多炮根各一个。独立裁判在根节点对所有候选进行固定 7 层 MultiPV，"
                  "每着再以 65,536 节点从同一父局复核，含界限的分数不纳入。原引擎单线程第七层实际搜索顺序取自 Deep 根记录。"])
    for key,v in ranking.items():
        lines.append(f"\n- `{key}` 的裁判首选为 `{v['referenceBest']}`，在引擎根排序中排第 "
                     f"{v['referenceBestSearchOrderingRank']}。引擎首选 `{v['picked']}` 在裁判排序中排第 {v['pickedReferenceRank']}。")
    review_file = folder/"ordering-review.json"
    if review_file.exists():
        review = read_json(review_file)
        if review["engineSha256"]!=meta["binarySha256"] or review["suiteSha256"]!=meta["suiteSha256"]:
            raise ValueError("ordering reference does not match the benchmark")
        lines.extend(["",f"另取上述两个根的实际子节点，分别对所有合法应着进行裁判深 {review['referenceDepth']} 全候选复核。",""])
        for sample in review["roots"]:
            best = [m for m in sample["moves"] if m["move"] in sample["referenceBestMoves"]]
            lines.append(f"- {sample['category']} 根走 `{sample['rootMove']}` 后共有 {len(sample['moves'])} 个应着，"
                         f"裁判并列首选中最靠前者在引擎排序中排第 {sample['earliestReferenceBestRank']}，"
                         f"被降深的裁判首选有 {sum((m['reduction'] or 0)>0 for m in best)} 个。")
        lines.extend(["","每个应着的排序分、搜索状态、降深量和裁判结果随报告保存。[排序复核明细](ordering-review.json)"])
    lines.extend(["","## 4　剪枝、置换表与重搜成本","",
                  "| 机制 | 搜索次数 | 重搜或验证次数 | 重搜或验证子树节点 |",
                  "| --- | ---: | ---: | ---: |",
                  f"| PVS | {c['pvsZeroWindowSearch']:,} | {c['pvsResearch']:,} | {c['pvsResearchNodes']:,} |",
                  f"| LMR | {c['lmrApplied']:,} | {c['lmrResearch']:,} | {c['lmrResearchNodes']:,} |",
                  f"| Aspiration | {asp_attempt:,} | {root['aspirationResearch']:,} | {root['aspirationResearchNodes']:,} |",
                  f"| 根着复核 | {root['rootVerificationAttempts']:,} | {verify_complete:,} | {root['rootVerificationNodes']:,} |",
                  "",f"首着子树合计 {c['firstMoveNodes']:,} 节点，后续 PVS 零窗探测 {c['pvsProbeNodes']:,} 节点，"
                  f"LMR 降深探测 {c['lmrProbeNodes']:,} 节点。"
                  f"PVS 全窗重搜率 {pct(c['pvsResearch'],c['pvsZeroWindowSearch'])}，LMR 全深复核率 {pct(c['lmrResearch'],c['lmrApplied'])}。"
                  f"首选 TT 着时零窗后全窗重搜率为 {pct(c['pvsResearchWithTtFirst'],c['pvsWithTtFirst'])}，"
                  f"其余情况为 {pct(c['pvsResearch']-c['pvsResearchWithTtFirst'],c['pvsZeroWindowSearch']-c['pvsWithTtFirst'])}。"
                  "两组局面性质可能不同，比例只描述关联。",
                  "",f"LMR 全深复核后又进入 PVS 全窗重搜 {c['lmrToPvsResearch']:,} 次，"
                  f"这些全窗重搜访问 {c['lmrToPvsResearchNodes']:,} 个子树节点。一次访问可同时处于多个外层重搜内，"
                  "各项含子树成本会重叠。上一节的开关对照给出了净节点差。","",
                  "| 起始排序 | LMR 降深次数 | LMR 重搜次数 | LMR 重搜节点 | PVS 重搜次数 |",
                  "| --- | ---: | ---: | ---: | ---: |"])
    for i,label in enumerate(("1","2–4","5–8","9–16","17+")):
        lines.append("| "+label+" | "+" | ".join(f"{deep_arrays[k][i]:,}" for k in
                     ("lmrByRank","lmrRetryByRank","lmrRetryNodesByRank","pvsRetryByRank"))+" |")
    hist_rates = [pct(n,d) for n,d in zip(deep_arrays["historyCutoffs"],deep_arrays["historySearches"])]
    lines.extend(["",f"普通静着按历史分为零、低于 4 × 深度平方的非零分和达到该阈值的高分分组，"
                  f"实际截断率依次为 {'、'.join(hist_rates)}。有 {c['lmrLocalBest']:,} 个搜索节点的最终局部首选曾被降深。",
                  "",f"全开组前序迭代累计 {prev_nodes:,} 节点，最后一次完成迭代新增 {final_nodes:,} 节点，"
                  f"二者之比为 {pct(prev_nodes,final_nodes)}。先前迭代也为深层排序和置换表提供信息。",
                  "",f"NMP 尝试 {c['nmpAttempts']:,} 次、截断 {c['nmpCutoffs']:,} 次，空着子树 {c['nmpNodes']:,} 节点。"
                  f"TT 查询 {c['ttProbes']:,} 次，规则键匹配 {c['ttRuleKeyMatches']:,} 次，直接截断 {c['ttCutoffs']:,} 次。"
                  f"深度不足 {c['ttDepthInsufficient']:,} 次，界限不适用 {c['ttBoundRejected']:,} 次。"
                  f"TT 着可用 {c['ttMoveAvailable']:,} 次，实际进入排序 {c['ttMoveUsedForOrdering']:,} 次"
                  f"（{pct(c['ttMoveUsedForOrdering'],c['ttMoveAvailable'])}）。",
                  "",f"Futility、反向 futility、razoring 截断分别为 {c['futilityPrunes']:,}、"
                  f"{c['reverseFutilityPrunes']:,}、{c['razorCuts']:,}。"
                  f"SEE 共 {c['seeCalls']:,} 次、递归交换 {c['seeRecursionNodes']:,} 节点，硬过滤 {c['seeCuts']:,} 次。"
                  f"奇异验证门槛高于本表深度。60,000 节点实验中另有 {len(singular)} 条搜索记录触发奇异验证，"
                  f"累计 {sum(r['diagnostics']['counters']['singularVerificationNodes'] for r in singular):,} 个验证节点。"
                  f"深 6 的普通 futility 截断中，{deep_arrays['futilityPruneAlphaGap'][1]:,} 个的静态分落后 Alpha 128–255，"
                  f"占 {pct(deep_arrays['futilityPruneAlphaGap'][1],c['futilityPrunes'])}。剩余深度与分差直方图单列于汇总文件。[完整计数](summary.json)",
                  "", "同一批 48 个根的 Deep 耗时汇总如下。静态搜索含评估、生成等子操作，重搜也会嵌套。"
                  "各行表示所在机制包含的墙钟时间。","",
                  "| 机制 | 合计毫秒 |","| --- | ---: |"])
    for label,key in (("静态搜索","qsearchUs"),("评估","evalUs"),("走法生成","generationUs"),
                      ("排序","orderingUs"),("TT 查询","ttProbeUs"),("SEE","seeUs"),
                      ("PVS 全窗重搜","pvsResearchUs"),("LMR 全深复核","lmrResearchUs"),("空着搜索","nmpUs")):
        lines.append(f"| {label} | {c[key]/1000:.1f} |")
    lines.append(f"| Aspiration 重搜 | {aspiration_us/1000:.1f} |")
    lines.append(f"| 根着复核 | {verification_us/1000:.1f} |")
    lines.extend([
                  "","## 5　相同预算的决策质量","",
                  "固定节点依据实际访问次数停止，达到证明状态可提前结束。固定时间比较采用无诊断模式，"
                  "每档十轮，200 ms 取七种局面各一例。50、100、500、1000 ms 各取固定的开局、中局和车马残局三例。"
                  "重复局面的结果只描述这些固定测试题。","",
                  "| 开关 | 60,000 节点同着 / 48 | 可用 | 相对全开，cp | 200 ms 同着 / 70 | 可用 | 相对全开，cp |",
                  "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"])
    for arm in FACTORIAL:
        n,t=q["fixedNodes"][arm],q["fixedTime200"][arm]
        lines.append(f"| {arm} | {n['sameMove']} | {n['usable']} | {n['meanCp']:+.2f} | "
                     f"{t['sameMove']} | {t['usable']} | {t['meanCp']:+.2f} |")
    lines.extend(["","双线程与单线程也按相同的 200 ms 预算逐局、逐轮配对。下表裁判分差为双线程减单线程。","",
                  "| 开关 | 单 / 双线程总节点 | 单 / 双线程完成深度中位 | 同着 / 70 | 可用 | 分差，cp |",
                  "| --- | ---: | ---: | ---: | ---: | ---: |"])
    for arm,w in equal_time.items():
        score = w["quality"]
        lines.append(f"| {arm} | {w['nodes'][0]:,} / {w['nodes'][1]:,} | "
                     f"{w['depth'][0]['median']:.1f} / {w['depth'][1]['median']:.1f} | {score['sameMove']} | "
                     f"{score['usable']} | {score['meanCp']:+.2f} |")
    combined_nodes = q["fixedNodes"]["neither"]
    combined_time = q["fixedTime200"]["neither"]
    lines.extend(["",f"同样的 60,000 节点下，两种机制全关与全开有 {48-combined_nodes['sameMove']} 个根分歧，"
                  f"可比较决定的裁判均差为 {combined_nodes['meanCp']:+.2f} cp。"
                  f"在每步 200 ms 的 70 个配对中，分歧 {70-combined_time['sameMove']} 次，均差 {combined_time['meanCp']:+.2f} cp。"
                  "两种预算覆盖的局面数不同，固定时间的十次重复共用同一个根和裁判分。","",
                  "| 每步预算 | 完成深度中位 [P10, P90] | 节点中位 [P10, P90] | 十次均同着的根数 / 总根数 |",
                  "| --- | ---: | ---: | ---: |"])
    for ms,v in time_bands.items():
        stable = sum(len(x["moveFrequency"])==1 for x in v["perRootStability"].values())
        lines.append(f"| {ms} ms | {dist(v['completedDepth'])} | {dist(v['nodes'])} | {stable}/{len(v['perRootStability'])} |")
    largest=max(("pvsResearchNodes","lmrResearchNodes","aspirationResearchNodes","rootVerificationNodes"),
                key=lambda k:c.get(k,root.get(k,0)))
    interaction=(tests["neither"]["nodes"]-tests["no-pvs"]["nodes"])-(tests["no-lmr"]["nodes"]-nodes)
    risk = max((x for x in q["fixedNodes"]["no-lmr"]["disagreements"] if x.get("deltaCp",0)>0),
               key=lambda x:x["deltaCp"], default=None)
    lines.extend(["","## 6　B1 优先级与复算","",
                  f"四项含子树重搜成本中，最高为 `{largest}`。PVS 开启时，关闭 LMR 的节点差是 "
                  f"**{tests['no-lmr']['nodes']-nodes:+,}**。PVS 关闭时，对应差为 "
                  f"**{tests['neither']['nodes']-tests['no-pvs']['nodes']:+,}**。两者差值 "
                  f"**{interaction:+,}** 量化了这一批局面上两种机制的交互。"
                  f"在同样深度上，配合使用 PVS/LMR 相对双关少访问 {pct(tests['neither']['nodes']-nodes,tests['neither']['nodes'])} 节点。"])
    if risk:
        lines.extend(["",f"固定节点局面 `{risk['id']}` 中，全开选 `{risk['baseline']}`，关闭 LMR 后选 `{risk['candidate']}`，"
                      f"后者的独立裁判分高 {risk['deltaCp']} cp。这为后续复核降深策略提供了一个具体局面。"])
    lines.extend(["","B1 可按初始排序 2–4、5–8、9–16、17+ 分组复核造成裁判分变化的根着，"
                  "保留 PVS×LMR 四种对照并提高独立裁判预算，然后才决定是否修改降深公式。","",
                  "Fairy-Stockfish 14.0.1 XQ 使用内置象棋网络、单线程、4 MiB 冷表，从包含相同可逆历史的父局分别限着搜索。"
                  "不同着法间只比较普通分，杀棋与涉及重复规则、界限或未完成迭代者单列于 summary.json。"
                  "裁判分为有限节点的近似参考，样本不足以推断 Elo。每局面和每轮原始结果见同目录 gzip JSONL。",
                  "","从随附原始记录离线重建本报告，只需要 Python 和项目中的冻结局面集。","",
                  "```text",f"python -B scripts/learning/b0_benchmark.py report --out play/benchmarks/search-diagnostics-b0-2026-12-11","```","",
                  "完整复跑需要原版、更新版和裁判引擎三个可执行文件。替换下面的文件路径和适合本机的 CPU 掩码，版本哈希见 manifest.json 与 reference.json。",
                  "","```text","python -B scripts/learning/b0_benchmark.py all --engine CANDIDATE --baseline BASELINE --teacher FAIRY --affinity 0x14 --out NEW_DIRECTORY",
                  "python -B scripts/learning/b0_parity.py --engine CANDIDATE --baseline BASELINE --affinity 0x4 --out NEW_DIRECTORY",
                  "python -B scripts/learning/b0_ordering_review.py --engine CANDIDATE --teacher FAIRY --affinity 0x4 --out NEW_DIRECTORY/ordering-review.json",
                  "python -B scripts/learning/b0_benchmark.py report --out NEW_DIRECTORY","```","",
                  "局面来源为项目回归题以及 Yu-Han Tseng 和 Bo-Nian Chen 的 Chinese Chess Practical Dataset。固定集合保留每个实战根的原谱路径和可逆历史。"
                  "[CCPD](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset/tree/368a47a947773dd8692c026e286dd19b6277b993) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)",""])
    (folder/"report.md").write_text("\n".join(lines),encoding="utf8")
