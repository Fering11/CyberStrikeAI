/**
 * 顶栏运行中任务：每条任务是一枚紧凑的胶囊，显示转圈、≤4 字标题与运行时长。
 * 运行中绿色打底，等待审批红色打底；点击胶囊跳转到对应会话。
 */
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../lib/i18n';

export const FINAL_TASK_STATUSES = new Set([
    'failed',
    'timeout',
    'cancelled',
    'completed',
    'cleanup_unconfirmed'
]);

const TASK_STATUS_META = {
    running: { key: 'tasks.statusRunning', fallback: '执行中' },
    cancelling: { key: 'tasks.statusCancelling', fallback: '取消中' },
    cleaning: { key: 'tasks.statusCleaning', fallback: '清理中' },
    cleanup_failed: { key: 'tasks.statusCleanupFailed', fallback: '清理异常' },
    cleanup_unconfirmed: { key: 'tasks.statusCleanupUnconfirmed', fallback: '停止待确认' },
    failed: { key: 'tasks.statusFailed', fallback: '执行失败' },
    timeout: { key: 'tasks.statusTimeout', fallback: '执行超时' },
    cancelled: { key: 'tasks.statusCancelled', fallback: '已取消' },
    completed: { key: 'tasks.statusCompleted', fallback: '已完成' }
};

const WAITING_PATTERN = /wait|pending|approv|ask/i;
const TITLE_LIMIT = 4;

function sortActiveTasks(tasks) {
    return (Array.isArray(tasks) ? tasks : [])
        .filter(Boolean)
        .slice()
        .sort((a, b) => {
            const aParsed = Date.parse(a?.startedAt || '');
            const bParsed = Date.parse(b?.startedAt || '');
            const aTime = Number.isFinite(aParsed) ? aParsed : Number.MAX_SAFE_INTEGER;
            const bTime = Number.isFinite(bParsed) ? bParsed : Number.MAX_SAFE_INTEGER;
            if (aTime !== bTime) return aTime - bTime;
            const convDiff = String(a?.conversationId || '').localeCompare(String(b?.conversationId || ''));
            if (convDiff !== 0) return convDiff;
            return String(a?.runId || '').localeCompare(String(b?.runId || ''));
        });
}

function resolveTaskTitle(task, currentConversationId, currentConversationTitle, t) {
    const taskConvId = String(task?.conversationId || '').trim();
    if (taskConvId && taskConvId === currentConversationId && String(currentConversationTitle || '').trim()) {
        return String(currentConversationTitle).trim();
    }
    const title = String(task?.title || '').trim();
    if (title) return title;
    const message = String(task?.message || '').trim();
    if (message) return message;
    return t('tasks.unnamedTask', null, '未命名任务');
}

/**
 * 标题最多 4 个字符宽度：全角记 1、半角记 0.5，超出截断并加省略号。
 * 这样中文显示 4 个字，英文/数字不会被切得过碎。
 */
function trimTitle(value) {
    const chars = Array.from(String(value || '').trim());
    const output = [];
    let units = 0;
    for (const char of chars) {
        const width = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/.test(char) ? 1 : 0.5;
        if (units + width > TITLE_LIMIT) return `${output.join('')}…`;
        output.push(char);
        units += width;
    }
    return output.join('');
}

function formatElapsed(startedAt, now) {
    const start = Date.parse(startedAt || '');
    if (!Number.isFinite(start)) return '00:00';
    const seconds = Math.max(0, Math.floor((now - start) / 1000));
    const pad = value => String(value).padStart(2, '0');
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours > 0
        ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
        : `${pad(minutes)}:${pad(seconds % 60)}`;
}

export default function ActiveTasksBar({
    tasks,
    currentConversationId = '',
    currentConversationTitle = '',
    waitingConversationIds,
    onSelect
}) {
    const { t } = useI18n();
    const sortedTasks = useMemo(() => sortActiveTasks(tasks), [tasks]);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (!sortedTasks.length) return undefined;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [sortedTasks.length]);

    if (!sortedTasks.length) return null;

    return (
        <div
            className="chat-active-tasks"
            role="region"
            aria-label={t('dashboard.runningTasks', null, '运行中任务')}
        >
            {sortedTasks.map((task, index) => {
                const taskConvId = String(task?.conversationId || '').trim();
                const statusKey = String(task?.status || 'running').toLowerCase();
                const meta = TASK_STATUS_META[statusKey] || TASK_STATUS_META.running;
                const isWaiting = Boolean(
                    (taskConvId && waitingConversationIds?.has?.(taskConvId))
                    || WAITING_PATTERN.test(statusKey)
                );
                const isTerminal = FINAL_TASK_STATUSES.has(statusKey);
                const state = isWaiting ? 'waiting' : isTerminal ? (statusKey === 'completed' ? 'done' : 'failed') : 'running';
                const statusLabel = isWaiting
                    ? t('tasks.statusWaitingApproval', null, '待审批')
                    : t(meta.key, null, meta.fallback);
                const fullTitle = resolveTaskTitle(task, currentConversationId, currentConversationTitle, t);
                const elapsed = formatElapsed(task?.startedAt, now);
                const isCurrent = Boolean(taskConvId && taskConvId === currentConversationId);

                return (
                    <button
                        key={task?.runId || `${taskConvId || 'task'}-${index}`}
                        type="button"
                        className="chat-task-chip"
                        data-state={state}
                        data-current={isCurrent || undefined}
                        data-conversation-id={taskConvId || undefined}
                        title={`${t('tasks.viewConversation', null, '查看对话')}：${fullTitle}`}
                        aria-label={`${statusLabel} · ${fullTitle} · ${elapsed}`}
                        aria-current={isCurrent ? 'true' : undefined}
                        disabled={!taskConvId}
                        onClick={() => taskConvId && onSelect?.(taskConvId)}
                    >
                        <span className="chat-task-chip-spinner" aria-hidden="true" />
                        <span className="chat-task-chip-title" title={fullTitle}>{trimTitle(fullTitle)}</span>
                        <span className="chat-task-chip-time">{elapsed}</span>
                    </button>
                );
            })}
        </div>
    );
}
