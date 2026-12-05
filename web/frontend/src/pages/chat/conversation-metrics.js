/**
 * 对话累计用量统计：轮次、步数、tok/s、总 token、缓存命中率、上下文窗口占比。
 * 数据来源：会话历史消息的 processDetails + 当前流式 run 的原始事件。
 * 只统计主代理（agentRole !== 'subagent'），子代理不计入。
 */

function toNum(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function isMainAgent(data) {
    return String((data && data.agentRole) || '').toLowerCase() !== 'subagent';
}

function emptyAcc() {
    return {
        rounds: 0,
        steps: 0,
        hasUsage: false,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cachedTokens: 0,
        contextTokens: 0,
        contextWindow: 0,
        generationMs: 0,
        breakdown: null,
        activeMs: 0
    };
}

function applyEvent(acc, type, data) {
    if (!data || typeof data !== 'object') return;
    if (!isMainAgent(data)) return;
    if (type === 'tool_call') {
        acc.steps += 1;
        return;
    }
    if (type === 'agent_usage_summary' || type === 'eino_usage_summary') {
        acc.hasUsage = true;
        acc.rounds += toNum(data.modelCalls);
        acc.promptTokens += toNum(data.promptTokens);
        acc.completionTokens += toNum(data.completionTokens);
        acc.totalTokens += toNum(data.totalTokens) || (toNum(data.promptTokens) + toNum(data.completionTokens));
        acc.cachedTokens += toNum(data.cachedTokens);
        acc.generationMs += toNum(data.generationMs);
        if (toNum(data.contextTokens) > 0) acc.contextTokens = toNum(data.contextTokens);
        if (toNum(data.contextWindow) > 0) acc.contextWindow = toNum(data.contextWindow);
        if (data.contextBreakdown && typeof data.contextBreakdown === 'object') {
            const b = data.contextBreakdown;
            acc.breakdown = {
                systemPromptTokens: toNum(b.systemPromptTokens),
                toolTokens: toNum(b.toolTokens),
                messageTokens: toNum(b.messageTokens)
            };
        }
    }
}

/** 从历史消息（含 processDetails）累计，只计主代理。 */
export function computeHistoryMetrics(messages) {
    const acc = emptyAcc();
    let activeMs = 0;
    const list = Array.isArray(messages) ? messages : [];
    for (const message of list) {
        const details = Array.isArray(message?.processDetails) ? message.processDetails : [];
        let minTs = Infinity;
        let maxTs = -Infinity;
        for (const detail of details) {
            const data = detail && detail.data;
            applyEvent(acc, detail && detail.eventType, data);
            if (!isMainAgent(data)) continue;
            const ts = Date.parse(detail && detail.createdAt);
            if (Number.isFinite(ts)) {
                if (ts < minTs) minTs = ts;
                if (ts > maxTs) maxTs = ts;
            }
        }
        if (maxTs > minTs) activeMs += (maxTs - minTs);
    }
    acc.activeMs = activeMs;
    return acc;
}

/** 从当前流式 run 的原始事件累计。 */
export function computeLiveMetrics(live) {
    const acc = emptyAcc();
    if (!live) return acc;
    const events = Array.isArray(live.events) ? live.events : [];
    let minAt = Infinity;
    let maxAt = -Infinity;
    for (const event of events) {
        if (!event) continue;
        const data = event.data;
        applyEvent(acc, event.type, data);
        if (!isMainAgent(data)) continue;
        const at = Number(event.at);
        if (Number.isFinite(at)) {
            if (at < minAt) minAt = at;
            if (at > maxAt) maxAt = at;
        }
    }
    let span = maxAt > minAt ? (maxAt - minAt) : 0;
    if (live.status === 'streaming' && live.startedAt) {
        const elapsed = Date.now() - Number(live.startedAt);
        if (elapsed > span) span = elapsed;
    }
    acc.activeMs = span;
    return acc;
}

/** 合并历史 + 流式，产出可渲染的统计数字。 */
export function buildMetricsSummary(historyAcc, liveAcc, fallbackContextWindow = 0) {
    const history = historyAcc || emptyAcc();
    const live = liveAcc || emptyAcc();
    const rounds = history.rounds + live.rounds;
    const steps = history.steps + live.steps;
    const promptTokens = history.promptTokens + live.promptTokens;
    const completionTokens = history.completionTokens + live.completionTokens;
    const totalTokens = history.totalTokens + live.totalTokens;
    const cachedTokens = history.cachedTokens + live.cachedTokens;
    const activeMs = history.activeMs + live.activeMs;
    const generationMs = history.generationMs + live.generationMs;
    const contextTokens = live.contextTokens || history.contextTokens;
    const contextWindow = live.contextWindow || history.contextWindow || toNum(fallbackContextWindow);
    const hasUsage = history.hasUsage || live.hasUsage;

    // 纯生成速率：优先用「首 token → 末 token」的生成时长；缺失时回退到活跃时长。
    const speedMs = generationMs > 0 ? generationMs : activeMs;
    const tokPerSec = speedMs > 0 ? completionTokens / (speedMs / 1000) : 0;
    const cacheHit = promptTokens > 0 ? Math.min(100, (cachedTokens / promptTokens) * 100) : 0;
    const contextPct = contextWindow > 0 && contextTokens > 0
        ? Math.min(100, (contextTokens / contextWindow) * 100)
        : 0;

    return {
        rounds,
        steps,
        totalTokens,
        tokPerSec,
        cacheHit,
        contextPct,
        contextTokens,
        contextWindow,
        breakdown: live.breakdown || history.breakdown || null,
        hasAny: rounds > 0 || steps > 0 || hasUsage
    };
}
