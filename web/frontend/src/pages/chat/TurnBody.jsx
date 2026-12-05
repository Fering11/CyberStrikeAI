/**
 * 单轮消息体：执行过程以紧凑单行折叠呈现，助手正文以全宽 Markdown 直接展示。
 * 结构参考 deepseek-harness：过程组头 → 24px 过程行 → 全宽回复，不再使用气泡与卡片。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Spin, Typography } from '@douyinfe/semi-ui';
import {
    IconAlertTriangle,
    IconBulb,
    IconChevronDown,
    IconCrossCircleStroked,
    IconHistogram,
    IconInfoCircle,
    IconList,
    IconTerminal,
    IconTickCircle
} from '@douyinfe/semi-icons';
import { MarkdownView, JsonViewer } from '../../components/ui';
import { api, errorMessage } from '../../lib/http';
import { formatNumber } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import {
    extractProcessDetailArgs,
    extractProcessDetailResult,
    firstLinePreview,
    prettyJson,
    summarizeArguments,
    truncateText
} from './stream';

const { Text } = Typography;

const TOOL_STATUS = {
    running: { label: '执行中', status: 'running' },
    success: { label: '完成', status: 'success' },
    failed: { label: '失败', status: 'failed' },
    cancelled: { label: '已取消', status: 'cancelled' },
    blocked: { label: '已拦截', status: 'blocked' }
};

const NOTE_ICON = {
    info: <IconInfoCircle size="small" />,
    success: <IconTickCircle size="small" />,
    warning: <IconAlertTriangle size="small" />,
    danger: <IconCrossCircleStroked size="small" />
};

function stripTitleDecorations(title) {
    return String(title || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
}

/** 单行过程行：16px 图标 + 13px 标签 + 省略号摘要 + 右侧状态与箭头。 */
function ProcessRow({
    icon,
    label,
    preview,
    suffix,
    status,
    expandable = true,
    open = false,
    onToggle,
    rowClassName = '',
    labelClassName = '',
    children
}) {
    const content = (
        <>
            <span className="chat-flow-leading" aria-hidden="true">{icon}</span>
            <span className={`chat-flow-label ${labelClassName}`.trim()}>{label}</span>
            {preview && !open && <span className="chat-flow-preview">{preview}</span>}
            {suffix && <span className="chat-flow-suffix">{suffix}</span>}
            {status && <span className="chat-flow-status" data-status={status.status}>{status.label}</span>}
            {expandable && <IconChevronDown className="chat-flow-chevron" aria-hidden="true" />}
        </>
    );
    return (
        <div className={`chat-flow-row ${rowClassName}`.trim()} data-open={open ? '' : undefined}>
            {expandable ? (
                <button type="button" className="chat-flow-row-head" aria-expanded={open} onClick={onToggle}>
                    {content}
                </button>
            ) : (
                <div className="chat-flow-row-head">{content}</div>
            )}
            {expandable && open && <div className="chat-flow-body">{children}</div>}
        </div>
    );
}

/** 执行过程组：组头显示运行状态与条目数，默认展开。 */
function ProcessGroup({ count, running, children }) {
    const [open, setOpen] = useState(true);
    return (
        <section className="chat-process" data-open={open ? '' : undefined} data-chat-process>
            <button
                type="button"
                className="chat-process-head"
                aria-expanded={open}
                onClick={() => setOpen(value => !value)}
            >
                <span className="chat-process-head-label">{running ? '正在执行' : '执行过程'}</span>
                <span className="chat-process-head-count">{count} 项</span>
                <IconChevronDown className="chat-flow-chevron" aria-hidden="true" />
            </button>
            {open && <div className="chat-process-list">{children}</div>}
        </section>
    );
}

function ReasoningBlock({ block }) {
    const [open, setOpen] = useState(false);
    const [loadedText, setLoadedText] = useState('');
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const abortRef = useRef(null);

    const effectiveText = block.text || loadedText;
    const textLength = effectiveText ? effectiveText.length : (Number(block.textLength) || 0);
    const needsFetch = Boolean(block.payloadDeferred && block.detailId && !effectiveText);

    const fetchDetail = useCallback(async () => {
        if (!block.detailId) return;
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setLoading(true);
        setLoadError('');
        try {
            const payload = await api.get(`/process-details/${encodeURIComponent(block.detailId)}`, null, { signal: controller.signal });
            if (controller.signal.aborted) return;
            const detail = payload?.processDetail;
            setLoadedText(String(detail?.message || ''));
        } catch (error) {
            if (!controller.signal.aborted) setLoadError(errorMessage(error, '加载思考过程失败'));
        } finally {
            if (abortRef.current === controller) {
                abortRef.current = null;
                setLoading(false);
            }
        }
    }, [block.detailId]);

    useEffect(() => () => abortRef.current?.abort(), []);

    useEffect(() => {
        if (open && needsFetch && !loading && !loadError) {
            void fetchDetail();
        }
    }, [open, needsFetch, loading, loadError, fetchDetail]);

    const displayText = useMemo(() => (open && effectiveText ? truncateText(effectiveText) : ''), [open, effectiveText]);
    const preview = useMemo(() => firstLinePreview(effectiveText), [effectiveText]);

    if (!effectiveText.trim() && !block.payloadDeferred) return null;
    const label = block.label === 'reasoning_chain' ? '推理过程' : '思考过程';
    return (
        <ProcessRow
            icon={<IconBulb size="small" />}
            label={`${label} · ${textLength} 字符`}
            labelClassName="chat-block-title"
            preview={preview}
            open={open}
            onToggle={() => setOpen(value => !value)}
        >
            {loading && (
                <div className="chat-flow-loading"><Spin size="small" /><span>正在加载思考过程…</span></div>
            )}
            {loadError && (
                <div className="chat-flow-error">
                    <span>{loadError}</span>
                    <button type="button" className="chat-link-btn" onClick={() => void fetchDetail()}>重试</button>
                </div>
            )}
            {displayText && <pre className="chat-pre">{displayText}</pre>}
        </ProcessRow>
    );
}

function ToolBlock({ block, index, total }) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [loadedArgs, setLoadedArgs] = useState(undefined);
    const [loadedResult, setLoadedResult] = useState(undefined);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const abortRef = useRef(null);

    const status = TOOL_STATUS[block.status] || TOOL_STATUS.running;
    const effectiveArgs = loadedArgs !== undefined ? loadedArgs : block.args;
    const effectiveResult = loadedResult !== undefined ? loadedResult : (block.result || '');
    const needArgs = Boolean(block.argsDeferred && block.callDetailId && loadedArgs === undefined);
    const needResult = Boolean(block.resultDeferred && block.resultDetailId && loadedResult === undefined);
    const hasInlineArgs = effectiveArgs !== null && effectiveArgs !== undefined && effectiveArgs !== '';
    const hasBody = Boolean(hasInlineArgs || effectiveResult || needArgs || needResult || block.hasDeferredPayload);

    const fetchDeferredDetails = useCallback(async () => {
        const idsToFetch = [];
        if (needArgs && block.callDetailId) idsToFetch.push({ kind: 'args', id: block.callDetailId });
        if (needResult && block.resultDetailId) idsToFetch.push({ kind: 'result', id: block.resultDetailId });
        if (!idsToFetch.length) return;

        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setLoading(true);
        setLoadError('');
        try {
            const results = await Promise.all(idsToFetch.map(async item => {
                const payload = await api.get(`/process-details/${encodeURIComponent(item.id)}`, null, { signal: controller.signal });
                return { kind: item.kind, detail: payload?.processDetail || null };
            }));
            if (controller.signal.aborted) return;
            for (const item of results) {
                if (item.kind === 'args') {
                    setLoadedArgs(extractProcessDetailArgs(item.detail));
                } else if (item.kind === 'result') {
                    setLoadedResult(extractProcessDetailResult(item.detail));
                }
            }
        } catch (error) {
            if (!controller.signal.aborted) setLoadError(errorMessage(error, '加载工具详情失败'));
        } finally {
            if (abortRef.current === controller) {
                abortRef.current = null;
                setLoading(false);
            }
        }
    }, [block.callDetailId, block.resultDetailId, needArgs, needResult]);

    useEffect(() => () => abortRef.current?.abort(), []);

    useEffect(() => {
        if (open && (needArgs || needResult) && !loading && !loadError) {
            void fetchDeferredDetails();
        }
    }, [open, needArgs, needResult, loading, loadError, fetchDeferredDetails]);

    const argsText = useMemo(() => (open ? prettyJson(effectiveArgs) : ''), [open, effectiveArgs]);
    const resultText = open ? effectiveResult : '';
    const name = block.toolName || t('chat.unknownTool', null, '未知工具');
    const label = `${block.agentName ? `${block.agentName} · ` : ''}${name} (${index}/${total})`;
    const preview = summarizeArguments(effectiveArgs);

    return (
        <ProcessRow
            icon={<IconTerminal size="small" />}
            label={label}
            labelClassName="chat-tool-name"
            preview={preview}
            status={status}
            expandable={hasBody}
            open={open}
            onToggle={() => setOpen(value => !value)}
            rowClassName="chat-tool"
        >
            {loading && (
                <div className="chat-flow-loading"><Spin size="small" /><span>正在加载工具详情…</span></div>
            )}
            {loadError && (
                <div className="chat-flow-error">
                    <span>{loadError}</span>
                    <button type="button" className="chat-link-btn" onClick={() => void fetchDeferredDetails()}>重试</button>
                </div>
            )}
            {argsText && (
                <>
                    <Text type="tertiary" size="small">参数</Text>
                    <pre className="chat-pre">{argsText}</pre>
                </>
            )}
            {resultText && (
                <>
                    <Text type="tertiary" size="small">结果</Text>
                    <pre className="chat-pre">{resultText}</pre>
                </>
            )}
        </ProcessRow>
    );
}

function NoteBlock({ block }) {
    const [open, setOpen] = useState(false);
    const tone = block.tone || 'info';
    return (
        <div className={`chat-note chat-note-${tone}`}>
            <div className="chat-note-head">
                <span className="chat-note-icon" aria-hidden="true">{NOTE_ICON[tone] || NOTE_ICON.info}</span>
                <span className="chat-note-title">{stripTitleDecorations(block.title)}</span>
                {block.data && (
                    <button type="button" className="chat-link-btn" onClick={() => setOpen(!open)}>
                        {open ? '收起 JSON' : '查看 JSON'}
                    </button>
                )}
            </div>
            {block.message && <div className="chat-note-body">{block.message}</div>}
            {open && block.data && <JsonViewer value={block.data} collapsed={false} title="事件数据" />}
        </div>
    );
}

function UsageSummaryBlock({ data }) {
    const { t, lang } = useI18n();
    const number = value => formatNumber(Math.max(0, Math.trunc(Number(value) || 0)), lang);
    const rows = [
        ['chat.piUsageModelCalls', data.modelCalls],
        ['chat.piUsagePromptTokens', data.promptTokens],
        ['chat.piUsageCompletionTokens', data.completionTokens],
        ['chat.piUsageTotalTokens', data.totalTokens]
    ];
    const optionalRows = [
        ['chat.piUsageCachedTokens', data.cachedTokens],
        ['chat.piUsageCacheWriteTokens', data.cacheWriteTokens],
        ['chat.piUsageReasoningTokens', data.reasoningTokens]
    ];
    const message = [...rows, ...optionalRows.filter(([, count]) => Number(count) > 0)]
        .map(([label, count]) => `${t(label)}: ${number(count)}`)
        .join('\n');
    const total = Number(data.totalTokens);
    const title = [
        data.agentName,
        t('chat.piUsageSummaryTitle'),
        Number.isFinite(total) && total > 0 ? number(total) : ''
    ].filter(Boolean).join(' · ');
    return (
        <div className="chat-note chat-note-usage">
            <div className="chat-note-head">
                <span className="chat-note-icon" aria-hidden="true"><IconHistogram size="small" /></span>
                <span className="chat-note-title">{title}</span>
            </div>
            <div className="chat-note-body">{message}</div>
        </div>
    );
}

function EventLog({ events }) {
    const [open, setOpen] = useState(false);
    if (!events || !events.length) return null;
    return (
        <ProcessRow
            icon={<IconList size="small" />}
            label="原始事件"
            suffix={`${events.length} 条`}
            open={open}
            onToggle={() => setOpen(value => !value)}
        >
            <pre className="chat-pre">
                {events.map((event, index) => `${index + 1}. ${JSON.stringify(event)}`).join('\n')}
            </pre>
        </ProcessRow>
    );
}

// 过程行数组在流式归约中是原地追加的，若在这里 memo，工具状态更新可能被跳过；
// 历史上由 MessageRow 的 memo 控制重渲染成本，这里保持普通组件即可。
function TurnBody({
    text,
    blocks,
    events,
    streaming = false,
    isAssistant = false
}) {
    const { t } = useI18n();
    const list = Array.isArray(blocks) ? blocks : [];
    const body = text || '';
    const rowCount = list.filter(block => block.kind !== 'iteration').length;
    const hasProcess = rowCount > 0 || Boolean(events && events.length);
    let toolIndex = 0;
    const toolCount = list.filter(block => block.kind === 'tool').length;

    const rows = list.map(block => {
        if (block.kind === 'reasoning') {
            return <ReasoningBlock key={block.id} block={block} />;
        }
        if (block.kind === 'tool') {
            toolIndex += 1;
            return <ToolBlock key={block.id} block={block} index={toolIndex} total={toolCount} />;
        }
        if (block.kind === 'iteration') {
            return (
                <div className="chat-flow-divider" key={block.id}>
                    <span className="chat-flow-divider-label">{block.title}</span>
                </div>
            );
        }
        if (block.kind === 'note') {
            return <NoteBlock key={block.id} block={block} />;
        }
        if (block.kind === 'usage') {
            return <UsageSummaryBlock key={block.id} data={block.data} />;
        }
        return null;
    });

    return (
        <div className="chat-turn-body">
            {hasProcess && (
                <ProcessGroup count={rowCount} running={streaming}>
                    {rows}
                    <EventLog events={events} />
                </ProcessGroup>
            )}
            {body.trim() ? (
                isAssistant ? (
                    <section className="chat-reply" data-chat-reply aria-label={t('chat.reply', null, '助手回复')}>
                        {streaming ? <pre className="chat-stream-text">{body}</pre> : <MarkdownView content={body} />}
                    </section>
                ) : (
                    <div className="chat-md"><MarkdownView content={body} /></div>
                )
            ) : streaming ? (
                <div className="chat-stream-placeholder">正在生成…</div>
            ) : null}
        </div>
    );
}

export default TurnBody;
