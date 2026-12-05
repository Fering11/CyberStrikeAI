/**
 * 轨迹视图的数据投影：把历史消息的 process_details 与当前流式块折叠为「轮次 → 记录行」。
 * 只做展示层投影，不改写消息或事件；工具调用与结果按 toolCallId + agentName 配对。
 */
import { firstLinePreview, summarizeArguments } from './stream';

const TAG_OF = {
    user: '用户',
    message: '回复',
    think: '思考',
    reason: '推理',
    tool: '工具',
    iteration: '轮次',
    notice: '通知',
    usage: '用量'
};

const NOTE_TONE = {
    hitl_interrupt: 'warning',
    hitl_resumed: 'success',
    hitl_rejected: 'danger',
    hitl_audit_agent_started: 'info',
    hitl_audit_agent: 'info',
    warning: 'warning',
    error: 'danger',
    timeout: 'danger',
    cancelled: 'danger',
    planning: 'info',
    agent_reply: 'info'
};

const NOTE_TITLE = {
    hitl_interrupt: '人工审批',
    hitl_resumed: '审批通过',
    hitl_rejected: '审批被拒绝',
    hitl_audit_agent_started: '审计代理审查中',
    hitl_audit_agent: '审计代理已裁决',
    planning: '规划',
    warning: '警告',
    error: '执行异常',
    timeout: '执行超时',
    cancelled: '已取消',
    iteration_limit_reached: '达到迭代上限',
    agent_empty_response_continue: '空回复续跑',
    agent_run_retry: '自动重试',
    pi_model_retry: '模型重试',
    pi_model_failover: '模型切换',
    finalization_check: '最终化校验未通过',
    user_interrupt_continue: '用户中断并继续'
};

function str(value) {
    return value === undefined || value === null ? '' : String(value);
}

export function toMillis(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    const parsed = Date.parse(str(value));
    return Number.isFinite(parsed) ? parsed : null;
}

export function formatClock(ms) {
    if (!ms) return '';
    const date = new Date(ms);
    const pad = value => String(value).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatDuration(ms) {
    if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const seconds = ms / 1000;
    if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes}m${Math.round(seconds % 60)}s`;
}

function toolStatus(data) {
    const explicit = str(data.displayStatus || data.status).toLowerCase();
    if (explicit === 'cancelled' || explicit === 'canceled') return 'cancelled';
    if (explicit === 'background_running') return 'running';
    if (explicit === 'blocked') return 'blocked';
    if (data.isError === true || data.success === false) return 'failed';
    return 'success';
}

function baseRow(kind, extra) {
    return {
        kind,
        tag: TAG_OF[kind] || '记录',
        title: '',
        preview: '',
        at: null,
        durationMs: null,
        tokens: null,
        status: '',
        agent: '',
        eventType: '',
        detail: null,
        callDetailId: '',
        resultDetailId: '',
        hasPayload: false,
        ...extra
    };
}

function noticeRow(key, title, message, tone, at, detail) {
    return baseRow('notice', {
        key,
        title,
        preview: firstLinePreview(message, 220),
        at,
        status: tone,
        eventType: detail?.eventType || '',
        detail
    });
}

/** 把一条助手消息的过程详情投影为记录行。 */
function rowsFromDetails(details, messageId) {
    const rows = [];
    const calls = new Map();
    let seq = 0;

    for (const detail of details || []) {
        const data = detail?.data && typeof detail.data === 'object' && !Array.isArray(detail.data) ? detail.data : {};
        const eventType = str(detail?.eventType);
        const message = str(detail?.message);
        const at = toMillis(detail?.createdAt);
        const key = `${messageId}-${detail?.id || `d${++seq}`}`;

        switch (eventType) {
            case 'iteration': {
                rows.push(baseRow('iteration', {
                    key,
                    title: `第 ${Number(data.iteration) || 1} 轮`,
                    preview: firstLinePreview(message, 160),
                    at,
                    agent: str(data.agentName),
                    eventType,
                    detail
                }));
                break;
            }
            case 'thinking':
            case 'reasoning_chain': {
                const deferred = Boolean(data._payloadDeferred && detail?.id && !message.trim());
                rows.push(baseRow(eventType === 'reasoning_chain' ? 'reason' : 'think', {
                    key,
                    title: eventType === 'reasoning_chain' ? '推理过程' : '思考过程',
                    preview: deferred ? '（按需加载）' : firstLinePreview(message, 220),
                    at,
                    tokens: Number(data._textLength) || null,
                    agent: str(data.agentName),
                    eventType,
                    callDetailId: deferred ? str(detail?.id) : '',
                    hasPayload: deferred,
                    detail
                }));
                break;
            }
            case 'tool_call': {
                const args = data.argumentsObj ?? data.arguments ?? null;
                const row = baseRow('tool', {
                    key,
                    title: str(data.toolName) || '工具',
                    preview: summarizeArguments(args),
                    at,
                    status: 'running',
                    agent: str(data.agentName),
                    eventType,
                    callDetailId: data._argsDeferred && detail?.id ? str(detail.id) : '',
                    hasPayload: Boolean(data._argsDeferred),
                    detail,
                    call: data,
                    toolCallId: str(data.toolCallId)
                });
                rows.push(row);
                if (row.toolCallId) {
                    calls.set(`${row.toolCallId}|${row.agent}`, row);
                }
                break;
            }
            case 'tool_result': {
                const callKey = `${str(data.toolCallId)}|${str(data.agentName)}`;
                let row = calls.get(callKey);
                if (!row) {
                    row = [...rows].reverse().find(item => item.kind === 'tool'
                        && item.title === str(data.toolName)
                        && item.status === 'running'
                        && (!data.agentName || item.agent === str(data.agentName)));
                }
                const status = toolStatus(data);
                const resultAt = at;
                if (row) {
                    row.status = status;
                    row.result = data.resultPreview ?? data.result ?? message;
                    row.durationMs = row.at && resultAt ? Math.max(0, resultAt - row.at) : null;
                    row.resultDetailId = data._payloadDeferred && detail?.id ? str(detail.id) : '';
                    row.hasPayload = row.hasPayload || Boolean(data._payloadDeferred);
                    row.resultDetail = detail;
                    row.preview = row.preview || firstLinePreview(row.result, 220);
                } else {
                    rows.push(baseRow('tool', {
                        key,
                        title: str(data.toolName) || '工具',
                        preview: firstLinePreview(data.resultPreview ?? data.result ?? message, 220),
                        at: resultAt,
                        status,
                        agent: str(data.agentName),
                        eventType,
                        resultDetailId: data._payloadDeferred && detail?.id ? str(detail.id) : '',
                        hasPayload: Boolean(data._payloadDeferred),
                        detail,
                        result: data.resultPreview ?? data.result ?? message
                    }));
                }
                break;
            }
            case 'agent_usage_summary': {
                rows.push(baseRow('usage', {
                    key,
                    title: str(data.agentName) ? `${str(data.agentName)} 用量` : '用量统计',
                    preview: `模型调用 ${Number(data.modelCalls) || 0} 次 · 共 ${Number(data.totalTokens) || 0} tokens`,
                    at,
                    tokens: Number(data.totalTokens) || null,
                    agent: str(data.agentName),
                    eventType,
                    detail
                }));
                break;
            }
            case 'progress':
                break;
            default: {
                if (!eventType) break;
                const tone = NOTE_TONE[eventType] || 'info';
                const title = eventType === 'agent_reply'
                    ? `${str(data.agentName) || '子代理'} 回复`
                    : (NOTE_TITLE[eventType] || eventType);
                if (message.trim() || Object.keys(data).length) {
                    rows.push(noticeRow(key, title, message, tone, at, detail));
                }
                break;
            }
        }
    }
    return rows;
}

function rowsFromLive(live) {
    const rows = [];
    const startedAt = Number(live?.startedAt) || null;
    for (const block of live?.blocks || []) {
        const key = `live-${block.id}`;
        const at = startedAt;
        if (block.kind === 'reasoning') {
            rows.push(baseRow(block.label === 'reasoning_chain' ? 'reason' : 'think', {
                key,
                title: block.label === 'reasoning_chain' ? '推理过程' : '思考过程',
                preview: firstLinePreview(block.text, 220),
                at,
                tokens: block.text ? block.text.length : (Number(block.textLength) || null),
                hasPayload: Boolean(block.payloadDeferred),
                callDetailId: block.detailId || '',
                detail: { eventType: block.label || 'thinking', message: block.text || '', data: {} }
            }));
            continue;
        }
        if (block.kind === 'tool') {
            rows.push(baseRow('tool', {
                key,
                title: block.toolName || '工具',
                preview: summarizeArguments(block.args),
                at,
                durationMs: block.status === 'running' ? null : null,
                status: block.status || 'running',
                agent: block.agentName || '',
                eventType: 'tool_call',
                callDetailId: block.callDetailId || '',
                resultDetailId: block.resultDetailId || '',
                hasPayload: Boolean(block.hasDeferredPayload),
                detail: {
                    eventType: 'tool_call',
                    message: '',
                    data: {
                        toolName: block.toolName,
                        agentName: block.agentName,
                        argumentsObj: block.args,
                        toolCallId: block.toolCallId,
                        result: block.result
                    }
                },
                result: block.result
            }));
            continue;
        }
        if (block.kind === 'note') {
            rows.push(noticeRow(key, block.title, block.message, block.tone || 'info', at, {
                eventType: 'note',
                message: block.message,
                data: block.data
            }));
            continue;
        }
        if (block.kind === 'usage') {
            rows.push(baseRow('usage', {
                key,
                title: '用量统计',
                preview: `共 ${Number(block.data?.totalTokens) || 0} tokens`,
                at,
                tokens: Number(block.data?.totalTokens) || null,
                eventType: 'agent_usage_summary',
                detail: { eventType: 'agent_usage_summary', message: '', data: block.data }
            }));
            continue;
        }
        if (block.kind === 'iteration') {
            rows.push(baseRow('iteration', {
                key,
                title: block.title || '轮次',
                preview: firstLinePreview(block.message, 160),
                at,
                eventType: 'iteration',
                detail: { eventType: 'iteration', message: block.message, data: {} }
            }));
        }
    }
    if (str(live?.text).trim()) {
        rows.push(baseRow('message', {
            key: `live-${live.id}-reply`,
            title: '本轮回复',
            preview: firstLinePreview(live.text, 220),
            at: startedAt,
            status: live.status === 'streaming' ? 'running' : '',
            detail: { eventType: 'response', message: live.text, data: {} },
            content: live.text
        }));
    }
    return rows;
}

/**
 * 构建轨迹轮次。
 * @param messages 会话历史消息（含 processDetails）。
 * @param live 当前流式状态。
 * @returns { turns, rowCount }
 */
export function buildTrajectory(messages, live) {
    const turns = [];
    let current = null;

    for (const message of messages || []) {
        const role = str(message?.role);
        if (role === 'system') continue;
        if (role === 'user') {
            current = {
                key: str(message.id) || `turn-${turns.length + 1}`,
                index: turns.length + 1,
                prompt: firstLinePreview(message.content, 200),
                at: toMillis(message.createdAt),
                endedAt: null,
                running: false,
                rows: [baseRow('user', {
                    key: `${message.id}-user`,
                    title: '用户消息',
                    preview: firstLinePreview(message.content, 220),
                    at: toMillis(message.createdAt),
                    eventType: 'user',
                    detail: { eventType: 'user', message: str(message.content), data: {} },
                    content: str(message.content)
                })]
            };
            turns.push(current);
            continue;
        }
        if (role !== 'assistant') continue;
        if (!current) {
            current = {
                key: str(message.id) || `turn-${turns.length + 1}`,
                index: turns.length + 1,
                prompt: '会话开头',
                at: toMillis(message.createdAt),
                endedAt: null,
                running: false,
                rows: []
            };
            turns.push(current);
        }
        current.rows.push(...rowsFromDetails(message.processDetails, str(message.id) || `m${turns.length}`));
        if (str(message.content).trim()) {
            current.rows.push(baseRow('message', {
                key: `${message.id}-reply`,
                title: '助手回复',
                preview: firstLinePreview(message.content, 220),
                at: toMillis(message.createdAt),
                status: '',
                detail: { eventType: 'response', message: str(message.content), data: {} },
                content: str(message.content)
            }));
        }
        current.endedAt = toMillis(message.createdAt);
    }

    if (live) {
        const rows = rowsFromLive(live);
        if (rows.length) {
            turns.push({
                key: `live-${live.id}`,
                index: turns.length + 1,
                prompt: '进行中的一轮',
                at: Number(live.startedAt) || null,
                endedAt: Number(live.endedAt) || null,
                running: live.status === 'streaming',
                rows
            });
        }
    }

    let rowCount = 0;
    for (const turn of turns) {
        for (const row of turn.rows) {
            rowCount += 1;
            row.index = rowCount;
        }
    }
    return { turns, rowCount };
}

/** 工具行在检查器中展示的输入文本。 */
export function rowInputText(row) {
    const data = row?.detail?.data || {};
    const args = data.argumentsObj ?? data.arguments ?? row?.call?.argumentsObj ?? row?.call;
    if (args === undefined || args === null || args === '') return '';
    if (typeof args === 'string') return args;
    try {
        return JSON.stringify(args, null, 2);
    } catch {
        return String(args);
    }
}

/** 工具行在检查器中展示的输出文本。 */
export function rowOutputText(row) {
    const raw = row?.result ?? row?.detail?.message ?? '';
    if (raw === undefined || raw === null || raw === '') return '';
    if (typeof raw === 'string') return raw;
    try {
        return JSON.stringify(raw, null, 2);
    } catch {
        return String(raw);
    }
}
