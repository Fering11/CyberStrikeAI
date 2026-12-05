/**
 * 轨迹标签：按轮次组织的事件记录表 + 选中记录检查器。
 * 视觉参考 deepseek-harness ui-trajectory：粘性轮次栏、38px 记录卡、类型标签与右侧时间列。
 */
import { useCallback, useMemo, useState } from 'react';
import { Button, Checkbox, Empty, Input, SideSheet, Spin, Typography } from '@douyinfe/semi-ui';
import { IconChevronDown, IconSearch } from '@douyinfe/semi-icons';
import { ErrorBanner, JsonViewer } from '../../components/ui';
import { api, errorMessage } from '../../lib/http';
import { formatNumber } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import {
    buildTrajectory,
    formatClock,
    formatDuration,
    rowInputText,
    rowOutputText
} from './trajectory';
import './TrajectoryPanel.css';

const { Text } = Typography;

const STATUS_LABEL = {
    running: '执行中',
    success: '完成',
    failed: '失败',
    cancelled: '已取消',
    blocked: '已拦截',
    warning: '待处理',
    danger: '异常',
    info: '提示'
};

function isThinking(row) {
    return row.kind === 'think' || row.kind === 'reason';
}

const TrajectoryPanel = function TrajectoryPanel({
    conversationId,
    messages,
    live,
    loading,
    error,
    onRetry
}) {
    const { t, lang } = useI18n();
    const [query, setQuery] = useState('');
    const [hideThinking, setHideThinking] = useState(false);
    const [collapsed, setCollapsed] = useState(() => new Set());
    const [selectedKey, setSelectedKey] = useState('');
    const [detailState, setDetailState] = useState({});

    const { turns, rowCount } = useMemo(() => buildTrajectory(messages, live), [messages, live]);

    const visibleTurns = useMemo(() => {
        const keyword = query.trim().toLowerCase();
        return turns
            .map(turn => {
                const rows = turn.rows.filter(row => {
                    if (hideThinking && isThinking(row)) return false;
                    if (!keyword) return true;
                    return [row.tag, row.title, row.preview, row.agent, row.status]
                        .join(' ')
                        .toLowerCase()
                        .includes(keyword);
                });
                return { ...turn, rows };
            })
            .filter(turn => turn.rows.length > 0);
    }, [turns, query, hideThinking]);

    const visibleRowCount = useMemo(
        () => visibleTurns.reduce((sum, turn) => sum + turn.rows.length, 0),
        [visibleTurns]
    );
    const allCollapsed = visibleTurns.length > 0 && visibleTurns.every(turn => collapsed.has(turn.key));

    const toggleTurn = useCallback(key => {
        setCollapsed(previous => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }, []);

    const toggleAll = useCallback(() => {
        setCollapsed(previous => {
            if (allCollapsed) return new Set();
            const next = new Set(previous);
            for (const turn of visibleTurns) next.add(turn.key);
            return next;
        });
    }, [allCollapsed, visibleTurns]);

    const selected = useMemo(() => {
        if (!selectedKey) return null;
        for (const turn of turns) {
            const row = turn.rows.find(item => item.key === selectedKey);
            if (row) return { row, turn };
        }
        return null;
    }, [turns, selectedKey]);

    const loadDetail = useCallback(async id => {
        if (!id) return;
        setDetailState(previous => ({ ...previous, [id]: { loading: true, error: '', detail: null } }));
        try {
            const payload = await api.get(`/process-details/${encodeURIComponent(id)}`);
            setDetailState(previous => ({ ...previous, [id]: { loading: false, error: '', detail: payload?.processDetail || null } }));
        } catch (err) {
            setDetailState(previous => ({ ...previous, [id]: { loading: false, error: errorMessage(err, '加载记录详情失败'), detail: null } }));
        }
    }, []);

    const row = selected?.row;
    const deferredId = row ? (row.callDetailId || row.resultDetailId) : '';
    const deferred = deferredId ? detailState[deferredId] : null;

    const inputText = useMemo(() => {
        if (deferred?.detail) {
            const data = deferred.detail.data || {};
            const args = data.argumentsObj ?? data.arguments ?? null;
            if (args !== undefined && args !== null && args !== '') {
                return typeof args === 'string' ? args : JSON.stringify(args, null, 2);
            }
        }
        return row ? rowInputText(row) : '';
    }, [row, deferred]);

    const outputText = useMemo(() => {
        if (deferred?.detail && deferred.detail.message) return String(deferred.detail.message);
        return row ? rowOutputText(row) : '';
    }, [row, deferred]);

    if (!conversationId && !messages?.length && !live) {
        return (
            <div className="trajectory">
                <div className="trajectory-empty">
                    <Empty title="暂无运行轨迹" description="开始对话后，这里会按轮次记录消息、工具调用与耗时。" />
                </div>
            </div>
        );
    }

    return (
        <div className="trajectory">
            <div className="trajectory-toolbar" role="toolbar" aria-label="轨迹工具栏">
                <div className="trajectory-toolbar-inner">
                    <Input
                        size="small"
                        prefix={<IconSearch />}
                        placeholder="搜索轨迹"
                        aria-label="搜索轨迹"
                        value={query}
                        showClear
                        onChange={setQuery}
                        className="trajectory-search"
                    />
                    <Button size="small" theme="borderless" onClick={toggleAll} disabled={!visibleTurns.length}>
                        {allCollapsed ? '展开全部' : '折叠全部'}
                    </Button>
                    <Checkbox checked={hideThinking} onChange={event => setHideThinking(event.target.checked)}>
                        隐藏思考
                    </Checkbox>
                    <span className="trajectory-count">
                        {query.trim() || hideThinking ? `${visibleRowCount} / ${rowCount}` : rowCount} 条记录
                    </span>
                </div>
            </div>
            <div className="trajectory-body chat-scroll">
                <ErrorBanner error={error} onRetry={onRetry} />
                {loading && (
                    <div className="trajectory-loading"><Spin size="middle" /></div>
                )}
                {!loading && !visibleTurns.length && (
                    <div className="trajectory-empty">
                        <Empty
                            title={query.trim() || hideThinking ? '没有匹配的记录' : '暂无运行轨迹'}
                            description={query.trim() ? '换个关键词，或清空筛选后重试。' : undefined}
                        />
                    </div>
                )}
                {visibleTurns.map(turn => {
                    const isCollapsed = collapsed.has(turn.key);
                    return (
                        <section className="trajectory-turn" key={turn.key} data-running={turn.running || undefined}>
                            <header className="trajectory-turn-head">
                                <button
                                    type="button"
                                    className="trajectory-turn-toggle"
                                    aria-expanded={!isCollapsed}
                                    onClick={() => toggleTurn(turn.key)}
                                >
                                    <IconChevronDown className="trajectory-chevron" aria-hidden="true" />
                                    <span className="trajectory-turn-label">第 {turn.index} 轮</span>
                                    <span className="trajectory-turn-prompt">{turn.prompt || '（无输入文本）'}</span>
                                </button>
                                {turn.running && <span className="trajectory-running">进行中</span>}
                                <div className="trajectory-columns" aria-hidden="true">
                                    <span>时间</span>
                                    <span>耗时</span>
                                    <span>Tokens</span>
                                </div>
                            </header>
                            {!isCollapsed && (
                                <div className="trajectory-rows">
                                    {turn.rows.map(item => (
                                        <div
                                            key={item.key}
                                            className="trajectory-row"
                                            role="button"
                                            tabIndex={0}
                                            aria-pressed={item.key === selectedKey}
                                            data-kind={item.kind}
                                            data-status={item.status || undefined}
                                            data-selected={item.key === selectedKey || undefined}
                                            onClick={() => setSelectedKey(item.key)}
                                            onKeyDown={event => {
                                                if (event.key !== 'Enter' && event.key !== ' ') return;
                                                event.preventDefault();
                                                setSelectedKey(item.key);
                                            }}
                                        >
                                            <span className="trajectory-index">#{item.index}</span>
                                            <span className="trajectory-tag" data-kind={item.kind}>{item.tag}</span>
                                            <span className="trajectory-title">{item.title}</span>
                                            <span className="trajectory-preview">{item.preview}</span>
                                            <span className="trajectory-cell trajectory-time">{formatClock(item.at)}</span>
                                            <span className="trajectory-cell trajectory-duration">{formatDuration(item.durationMs)}</span>
                                            <span className="trajectory-cell trajectory-tokens">
                                                {item.tokens ? formatNumber(item.tokens, lang) : ''}
                                            </span>
                                            <span className="trajectory-status-text">{STATUS_LABEL[item.status] || ''}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </section>
                    );
                })}
            </div>

            <SideSheet
                visible={Boolean(row)}
                width={520}
                title="轨迹详情"
                closeOnEsc
                onCancel={() => setSelectedKey('')}
                className="trajectory-sheet chat-scroll"
                bodyStyle={{ padding: '4px 20px 24px' }}
            >
                {row && (
                    <div className="trajectory-detail">
                        <div className="trajectory-detail-head">
                            <span className="trajectory-tag" data-kind={row.kind}>{row.tag}</span>
                            <Text strong>{row.title}</Text>
                        </div>
                        <dl className="trajectory-meta">
                            <div><dt>时间</dt><dd>{formatClock(row.at) || '—'}</dd></div>
                            <div><dt>耗时</dt><dd>{formatDuration(row.durationMs) || '—'}</dd></div>
                            <div><dt>状态</dt><dd>{STATUS_LABEL[row.status] || '—'}</dd></div>
                            <div><dt>Agent</dt><dd>{row.agent || '主代理'}</dd></div>
                            <div><dt>事件</dt><dd>{row.eventType || '—'}</dd></div>
                        </dl>

                        {deferredId && !deferred?.detail && (
                            <div className="trajectory-deferred">
                                <Button
                                    size="small"
                                    theme="light"
                                    loading={Boolean(deferred?.loading)}
                                    onClick={() => void loadDetail(deferredId)}
                                >
                                    加载完整记录
                                </Button>
                                {deferred?.error && <span className="trajectory-deferred-error">{deferred.error}</span>}
                            </div>
                        )}

                        {inputText && (
                            <section className="trajectory-section">
                                <h4>输入</h4>
                                <pre className="chat-pre">{inputText}</pre>
                            </section>
                        )}
                        {outputText && (
                            <section className="trajectory-section">
                                <h4>输出</h4>
                                <pre className="chat-pre">{outputText}</pre>
                            </section>
                        )}
                        {row.detail && (
                            <section className="trajectory-section">
                                <h4>原始记录</h4>
                                <JsonViewer value={deferred?.detail || row.detail} collapsed={false} title="process detail" />
                            </section>
                        )}
                        {!inputText && !outputText && (
                            <div className="trajectory-section trajectory-section-empty">
                                <span>{t('chat.trajectoryInlineOnly', null, '这条记录没有可展开的输入或输出正文。')}</span>
                            </div>
                        )}
                    </div>
                )}
            </SideSheet>
        </div>
    );
};

export default TrajectoryPanel;
