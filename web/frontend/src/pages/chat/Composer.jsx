import { useId, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Banner, Popover, Select, Tag, TextArea, Tooltip, Typography } from '@douyinfe/semi-ui';
import { IconArrowUp, IconChevronDown, IconDesktop, IconFolder, IconHistogram, IconPaperclip, IconPlus, IconRefresh, IconShield, IconStop, IconUser } from '@douyinfe/semi-icons';
import { useT } from '../../lib/i18n';
import { activeProjectOptions } from '../../lib/project-options';
import { modelChannelName } from '../../lib/model-channel';
import { ModelSettings } from './ChatSettings';
import { reasoningSummary } from './useModelPreferences';

const { Text } = Typography;

export const AGENT_MODES = ['single', 'deep', 'plan_execute', 'supervisor'];
const CREATE_PROJECT = '__create_project__';

function formatCompactCount(value) {
    const n = Math.max(0, Math.trunc(Number(value) || 0));
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return String(n);
}

/** 上下文占比圆环：纯 SVG 弧，显示百分比。 */
function ContextRing({ percent = 0, size = 14, stroke = 2 }) {
    const p = Math.max(0, Math.min(100, Number(percent) || 0));
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const dash = (p / 100) * c;
    return (
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="chat-context-ring" aria-hidden="true">
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth={stroke} />
            <circle
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke="currentColor"
                strokeWidth={stroke}
                strokeLinecap="round"
                strokeDasharray={`${dash} ${c - dash}`}
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
        </svg>
    );
}

/** 上下文用量悬浮面板：占比 + 进度条 + 构成明细。 */
function ContextPanel({ metrics, t }) {
    const used = Math.max(0, Number(metrics.contextTokens) || 0);
    const win = Math.max(0, Number(metrics.contextWindow) || 0);
    const pct = Math.max(0, Math.min(100, Number(metrics.contextPct) || 0));
    const b = metrics.breakdown;
    const rows = [];
    if (b && (b.systemPromptTokens + b.toolTokens + b.messageTokens) > 0) {
        rows.push({ key: 'system', label: t('chat.contextSystemPrompt', null, '系统提示词'), value: b.systemPromptTokens, color: 'var(--chat-ctx-system)' });
        rows.push({ key: 'tools', label: t('chat.contextTools', null, '工具定义'), value: b.toolTokens, color: 'var(--chat-ctx-tools)' });
        rows.push({ key: 'messages', label: t('chat.contextMessages', null, '对话消息'), value: b.messageTokens, color: 'var(--chat-ctx-messages)' });
    }
    const barTotal = rows.reduce((sum, row) => sum + row.value, 0) || used || 0;
    return (
        <div className="chat-context-panel">
            <div className="chat-context-panel-title">{t('chat.contextUsageTitle', null, '上下文用量')}</div>
            <div className="chat-context-panel-metric">
                <span className="chat-context-panel-pct">{Math.round(pct)}%</span>
                <span className="chat-context-panel-sub">
                    {t('chat.contextUsed', null, '已使用')} ~{formatCompactCount(used)} / {formatCompactCount(win)}
                </span>
            </div>
            <div className="chat-context-bar">
                {rows.length > 0 ? rows.map(row => (
                    <span
                        key={row.key}
                        className="chat-context-bar-seg"
                        style={{ width: `${barTotal > 0 ? (row.value / barTotal) * 100 : 0}%`, background: row.color }}
                    />
                )) : (
                    <span className="chat-context-bar-seg" style={{ width: `${pct}%`, background: 'var(--semi-color-primary)' }} />
                )}
            </div>
            <div className="chat-context-legend">
                {rows.length > 0 ? rows.map(row => (
                    <div className="chat-context-legend-row" key={row.key}>
                        <span className="chat-context-dot" style={{ background: row.color }} />
                        <span className="chat-context-legend-label">{row.label}</span>
                        <span className="chat-context-legend-value">~{formatCompactCount(row.value)}</span>
                    </div>
                )) : (
                    <>
                        <div className="chat-context-legend-row">
                            <span className="chat-context-dot" style={{ background: 'var(--semi-color-primary)' }} />
                            <span className="chat-context-legend-label">{t('chat.contextUsed', null, '已使用')}</span>
                            <span className="chat-context-legend-value">~{formatCompactCount(used)}</span>
                        </div>
                        <div className="chat-context-legend-row">
                            <span className="chat-context-dot" style={{ background: 'var(--semi-color-fill-2)' }} />
                            <span className="chat-context-legend-label">{t('chat.contextFree', null, '剩余可用')}</span>
                            <span className="chat-context-legend-value">~{formatCompactCount(Math.max(0, win - used))}</span>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

export default function Composer({
    value,
    onChange,
    onSend,
    onStop,
    canStop,
    sending,
    checkingRun,
    canWrite,
    canExecute,
    mode,
    onModeChange,
    projectId,
    onProjectChange,
    onCreateProject,
    projects,
    projectDisabled,
    role,
    onRoleChange,
    roles,
    roleDisabled,
    model,
    canReadConfig,
    onOpenHitl,
    attachments,
    onPickFiles,
    onRemoveAttachment,
    uploading,
    metrics
}) {
    const t = useT();
    const navigate = useNavigate();
    const fileRef = useRef(null);
    const modeLabelId = useId();
    const projectLabelId = useId();
    const roleLabelId = useId();
    const list = Array.isArray(attachments) ? attachments : [];
    const hasImageAttachment = list.some(item => (
        String(item?.mimeType || '').startsWith('image/')
        || /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(String(item?.fileName || ''))
    ));
    const modeOptions = useMemo(() => [
        {
            value: 'single',
            title: t('chat.agentModePiSingle', null, '单代理'),
            description: t('chat.agentModePiSingleHint', null, '使用设置中选择的 Pi 或兼容运行时执行单代理任务')
        },
        {
            value: 'deep',
            title: t('chat.agentModeDeep', null, 'Deep（DeepAgent）'),
            description: t('chat.agentModeDeepHint', null, 'Pi 多代理，适合复杂安全测试、多阶段 task 子代理委派与汇总')
        },
        {
            value: 'plan_execute',
            title: t('chat.agentModePlanExecuteLabel', null, 'Plan-Execute'),
            description: t('chat.agentModePlanExecuteHint', null, '规划 → 执行 → 重规划（单执行器带工具）')
        },
        {
            value: 'supervisor',
            title: t('chat.agentModeSupervisorLabel', null, 'Supervisor（专家路由）'),
            description: t('chat.agentModeSupervisorHint', null, '专家路由场景：监督者通过 transfer 动态分派多个专业子代理')
        }
    ].map(({ value, title, description }) => ({
        value,
        title,
        label: (
            <span className="chat-mode-option">
                <span>{title}</span>
                <span className="chat-mode-option-description">{description}</span>
            </span>
        )
    })), [t]);
    const projectOptions = [
        { value: '', label: t('chat.defaultWorkspace', null, '默认工作区') },
        ...activeProjectOptions(projects, t, {
            currentId: projectId,
            disableCurrentArchived: true,
            fallbackLabel: t('chat.boundProject', null, '已绑定项目')
        })
    ];
    if (projectId && !projectOptions.some(option => option.value === projectId)) {
        projectOptions.push({ value: projectId, label: t('chat.boundProject', null, '已绑定项目') });
    }
    if (onCreateProject) {
        projectOptions.push({ value: CREATE_PROJECT, label: `+ ${t('projects.newProject', null, '新建项目')}` });
    }
    const roleOptions = useMemo(() => {
        const list = (Array.isArray(roles) ? roles : []).filter(item => item?.name);
        const named = list
            .filter(item => item.enabled !== false && item.name !== '默认')
            .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
        const fallback = list.find(item => item.name === '默认');
        const toOption = item => ({
            value: item.name === '默认' ? '' : item.name,
            name: item.name === '默认' ? t('chat.defaultRole', null, '默认') : item.name,
            icon: item.icon || '',
            description: item.description || '',
            label: (
                <span className="chat-role-option">
                    <span className="chat-role-option-title">
                        {item.icon ? <span className="chat-role-icon" aria-hidden="true">{item.icon}</span> : null}
                        <span>{item.name === '默认' ? t('chat.defaultRole', null, '默认') : item.name}</span>
                    </span>
                    {item.description ? <span className="chat-role-option-description">{item.description}</span> : null}
                </span>
            )
        });
        const options = [toOption({
            name: '默认',
            icon: fallback?.icon || '',
            description: fallback?.description || ''
        })];
        const seen = new Set(['']);
        for (const item of named) {
            if (seen.has(item.name)) continue;
            seen.add(item.name);
            options.push(toOption(item));
        }
        if (role && !seen.has(role)) {
            const current = list.find(item => item.name === role);
            options.push(toOption(current || { name: role, icon: '', description: '' }));
        }
        return options;
    }, [role, roles, t]);
    const selectedRole = roleOptions.find(option => option.value === (role || '')) || roleOptions[0];
    const uploadingCount = Number(uploading) || list.filter(item => item.uploading).length;
    const blocked = !canWrite || !canExecute;
    const busy = sending || checkingRun;
    const channelId = model.channel || model.config.data?.default_channel;
    const channelName = channelId
        ? modelChannelName(channelId, model.config.data?.channels?.[channelId])
        : t('chat.aiChannelDefaultShort', null, '默认通道');
    const reasoningLabel = model.overrideBlocked
        ? reasoningSummary(t, 'default', '')
        : reasoningSummary(t, model.mode, model.effort);

    const handleKeyDown = event => {
        if (event.key !== 'Enter' || event.shiftKey) return;
        if (event.nativeEvent?.isComposing) return;
        event.preventDefault();
        if (busy || blocked || roleDisabled || uploadingCount > 0) return;
        onSend();
    };

    const sendDisabled = blocked || checkingRun || roleDisabled || uploadingCount > 0;

    return (
        <div className="chat-composer chat-scroll">
            {blocked && (
                <Banner
                    type="warning"
                    bordered
                    closeIcon={null}
                    className="chat-composer-banner"
                    description={!canWrite
                        ? t('chat.noWritePermission', null, '当前账号没有对话写入权限（chat:write），发送已禁用。')
                        : t('chat.noExecutePermission', null, '当前账号没有智能体执行权限（agent:execute），发送已禁用。')}
                />
            )}
            <div className="chat-composer-shell">
                <div className="chat-composer-box">
                    {/* 顶部一行：模式 / 工作区 / 角色 / 人机协同（可横向滚动），附件键靠右常驻 */}
                    <div className="chat-composer-head">
                        <div className="chat-composer-head-list">
                            <span id={modeLabelId} hidden>{t('chat.agentModeSelectAria', null, '选择对话执行模式')}</span>
                            <Select
                                value={mode}
                                optionList={modeOptions}
                                renderSelectedItem={option => <span title={option.title}>{option.title}</span>}
                                onChange={onModeChange}
                                prefix={<IconDesktop aria-hidden="true" />}
                                className="chat-context-select chat-composer-mode"
                                dropdownClassName="chat-mode-dropdown chat-scroll"
                                size="small"
                                position="topLeft"
                                aria-labelledby={modeLabelId}
                                disabled={busy || blocked}
                            />
                            <span className="chat-context-divider" aria-hidden="true" />
                            <span id={projectLabelId} hidden>{t('chat.chooseWorkspace', null, '选择会话工作区')}</span>
                            <Select
                                value={projectId}
                                optionList={projectOptions}
                                onChange={value => {
                                    if (value === CREATE_PROJECT) onCreateProject?.();
                                    else onProjectChange(value);
                                }}
                                prefix={<IconFolder aria-hidden="true" />}
                                className="chat-context-select chat-composer-project"
                                dropdownClassName="chat-project-dropdown chat-scroll"
                                dropdownMatchSelectWidth={false}
                                position="topLeft"
                                size="small"
                                renderSelectedItem={option => <span title={option.label}>{option.label}</span>}
                                aria-labelledby={projectLabelId}
                                disabled={busy || projectDisabled || !canWrite}
                            />
                            {onRoleChange && (
                                <>
                                    <span className="chat-context-divider" aria-hidden="true" />
                                    <span id={roleLabelId} hidden>{t('chat.selectRole', null, '选择角色')}</span>
                                    <Select
                                        value={role || ''}
                                        optionList={roleOptions}
                                        onChange={onRoleChange}
                                        prefix={selectedRole?.icon
                                            ? <span className="chat-role-icon" aria-hidden="true">{selectedRole.icon}</span>
                                            : <IconUser aria-hidden="true" />}
                                        className="chat-context-select chat-composer-role"
                                        dropdownClassName="chat-role-dropdown chat-scroll"
                                        dropdownMatchSelectWidth={false}
                                        position="topLeft"
                                        size="small"
                                        renderSelectedItem={option => <span title={option.description || option.name}>{option.name}</span>}
                                        aria-labelledby={roleLabelId}
                                        disabled={busy || roleDisabled || !canWrite}
                                    />
                                </>
                            )}
                            <span className="chat-context-divider" aria-hidden="true" />
                            <button
                                type="button"
                                className="chat-hitl-chip"
                                aria-label={t('chat.hitlTitle', null, '人机协同')}
                                title={t('chat.hitlTitle', null, '人机协同')}
                                disabled={!onOpenHitl}
                                onClick={onOpenHitl}
                            >
                                <IconShield size="small" aria-hidden="true" />
                                <span className="chat-chip-label">{t('chat.hitlTitle', null, '人机协同')}</span>
                            </button>
                            <span className="chat-context-divider" aria-hidden="true" />
                            <Popover
                                trigger="click"
                                position="topRight"
                                className="chat-model-popover"
                                condition={!busy}
                                content={<ModelSettings model={model} busy={busy || blocked} canReadConfig={canReadConfig} />}
                            >
                                <button
                                    type="button"
                                    className="chat-model-trigger"
                                    aria-label={t('chat.modelSettingsAria', null, '选择 AI 通道、模型与推理设置')}
                                    aria-haspopup="dialog"
                                    title={`${channelName} · ${reasoningLabel}`}
                                    disabled={busy}
                                >
                                    <span className="chat-model-name">{channelName}</span>
                                    <span className="chat-model-effort">{reasoningLabel}</span>
                                    <IconChevronDown size="small" aria-hidden="true" />
                                </button>
                            </Popover>
                        </div>
                        <Tooltip content={t('chat.selectFile', null, '选择附件')}>
                            <button
                                type="button"
                                className="chat-attach-pinned"
                                aria-label={t('chat.attachmentsLabel', null, '附件')}
                                title={t('chat.selectFile', null, '选择附件')}
                                disabled={blocked}
                                onClick={() => fileRef.current?.click()}
                            >
                                <IconPlus />
                            </button>
                        </Tooltip>
                    </div>
                    <input
                        ref={fileRef}
                        type="file"
                        multiple
                        hidden
                        onChange={event => {
                            if (event.target.files?.length) onPickFiles(Array.from(event.target.files));
                            event.target.value = '';
                        }}
                    />
                    {list.length > 0 && (
                        <div className="chat-file-list">
                            {list.map(file => (
                                <Tag
                                    key={file.id}
                                    className={`chat-file-chip ${file.error ? 'is-error' : ''} ${file.uploading ? 'is-uploading' : ''}`}
                                    size="large"
                                    color={file.error ? 'red' : (file.uploading ? 'amber' : 'blue')}
                                    closable
                                    onClose={() => onRemoveAttachment(file.id)}
                                >
                                    <IconPaperclip size="small" />
                                    <span className="chat-file-name" title={file.fileName}>{file.fileName}</span>
                                    <span className="chat-file-state">
                                        {file.uploading ? '上传中…' : (file.error ? '上传失败' : '已上传')}
                                    </span>
                                </Tag>
                            ))}
                        </div>
                    )}
                    {hasImageAttachment && canReadConfig && !model.config.loading && model.vision?.nativeMode !== 'enabled' && (
                        <div className={`chat-image-vision-tip${model.vision?.ready ? ' is-ready' : ''}`}>
                            <span>
                                {model.vision?.ready
                                    ? `已启用独立视觉模型（${model.vision.model}），若当前模型不支持图片输入将自动通过 analyze_image 识图。`
                                    : '若当前对话模型不支持识别图片，可开启独立「视觉分析模型」代为识图（或为支持识图的通道启用原生图片输入）。'}
                            </span>
                            <button
                                type="button"
                                className="chat-vision-entry-link"
                                onClick={() => navigate('/settings?section=models&focus=vision')}
                            >
                                {model.vision?.ready ? '切换视觉模型' : '去开启视觉模型'}
                            </button>
                        </div>
                    )}
                    {/* 正文：整行留给文本，发送键占据右下角窄槽（绝对定位，始终贴最后一行） */}
                    <div className="chat-composer-body">
                        <TextArea
                            className="chat-textarea"
                            borderless
                            value={value}
                            onChange={onChange}
                            onKeyDown={handleKeyDown}
                            disabled={blocked}
                            autosize={{ minRows: 1, maxRows: 6 }}
                            aria-label={t('chat.composerLabel', null, '对话内容')}
                            placeholder={t('chat.composerPlaceholder', null, '描述目标、授权范围与需求，或附上相关材料…')}
                        />
                        {sending ? (
                            <Tooltip content={t('chat.stop', null, '停止')}>
                                <button
                                    type="button"
                                    className="chat-send-btn is-stop"
                                    aria-label={t('chat.stop', null, '停止')}
                                    title={t('chat.stop', null, '停止')}
                                    onClick={onStop}
                                    disabled={!canStop}
                                >
                                    <IconStop aria-hidden="true" />
                                </button>
                            </Tooltip>
                        ) : (
                            <Tooltip content={t('chat.sendHint', null, 'Enter 发送 · Shift+Enter 换行')}>
                                <button
                                    type="button"
                                    className="chat-send-btn"
                                    aria-label={t('chat.send', null, '发送')}
                                    title={t('chat.send', null, '发送')}
                                    disabled={sendDisabled}
                                    onClick={onSend}
                                >
                                    <IconArrowUp aria-hidden="true" />
                                </button>
                            </Tooltip>
                        )}
                    </div>
                    {uploadingCount > 0 && (
                        <Text type="tertiary" size="small" role="status">
                            {t('chat.waitingAttachmentsUpload', null, '附件上传中…')}
                        </Text>
                    )}
                </div>
                {metrics && metrics.hasAny && (
                    <div className="chat-composer-metrics" aria-label={t('chat.composerMetrics', null, '对话用量统计')}>
                        <span className="chat-metric-group">
                            <IconRefresh className="chat-metric-icon" size="small" aria-hidden="true" />
                            <span><b>{formatCompactCount(metrics.rounds)}</b> {t('chat.metricRounds', null, '轮')} <b>{formatCompactCount(metrics.steps)}</b> {t('chat.metricSteps', null, '步')}</span>
                            <span className="chat-metric-dot">·</span>
                            <span><b>{formatCompactCount(Math.round(metrics.tokPerSec))}</b> tok/s</span>
                        </span>
                        <span className="chat-metric-group">
                            <IconHistogram className="chat-metric-icon" size="small" aria-hidden="true" />
                            <span><b>{formatCompactCount(metrics.totalTokens)}</b> tok</span>
                            <span className="chat-metric-dot">·</span>
                            <span>{t('chat.metricCacheHit', null, '缓存命中')} <b>{Math.round(metrics.cacheHit)}%</b></span>
                        </span>
                        {metrics.contextPct > 0 && (
                            <Popover
                                trigger="click"
                                position="topRight"
                                className="chat-context-popover"
                                content={<ContextPanel metrics={metrics} t={t} />}
                            >
                                <button
                                    type="button"
                                    className="chat-context-trigger"
                                    aria-label={t('chat.contextUsageTitle', null, '上下文用量')}
                                    title={t('chat.contextUsageTitle', null, '上下文用量')}
                                >
                                    <ContextRing percent={metrics.contextPct} />
                                    <span>{Math.round(metrics.contextPct)}%</span>
                                </button>
                            </Popover>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
