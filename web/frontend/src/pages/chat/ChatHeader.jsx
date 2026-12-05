import { Space, Tag } from '@douyinfe/semi-ui';
import { IconMenu, IconRefresh } from '@douyinfe/semi-icons';
import { useT } from '../../lib/i18n';

const MODE_TAG = {
    single: { key: 'chat.agentModePiSingle', label: '单代理', color: 'blue' },
    deep: { key: 'chat.agentModeDeep', label: 'Deep', color: 'purple' },
    plan_execute: { key: 'chat.agentModePlanExecuteLabel', label: 'Plan-Execute', color: 'orange' },
    supervisor: { key: 'chat.agentModeSupervisorLabel', label: 'Supervisor', color: 'green' }
};

export default function ChatHeader({
    conversation, mode, hitlCount, conversationId, narrow, onToggleSidebar, onRefresh,
    view, onViewChange
}) {
    const t = useT();
    const modeTag = MODE_TAG[mode] || MODE_TAG.single;
    const title = conversation?.title || t('chat.newChat', null, '新对话');
    // 标签行常驻：无会话时只置灰「轨迹」，头部高度不变，正文不会因标签行出现而跳动。
    const canTrajectory = Boolean(conversationId);

    return (
        <header className="chat-header">
            <div className="chat-header-main">
                {narrow && (
                    <button
                        type="button"
                        className="chat-header-icon"
                        aria-label={t('chat.conversations', null, '会话')}
                        title={t('chat.conversations', null, '会话')}
                        onClick={onToggleSidebar}
                    >
                        <IconMenu />
                    </button>
                )}
                <div className="chat-title-cluster">
                    <h3 className="chat-title chat-header-title" title={title}>{title}</h3>
                    <Space spacing={6} wrap className="chat-header-tags">
                        {conversation?.pinned && (
                            <Tag size="small" color="amber">{t('chat.pinned', null, '已置顶')}</Tag>
                        )}
                        <Tag size="small" color={modeTag.color}>{t(modeTag.key, null, modeTag.label)}</Tag>
                        {hitlCount > 0 && (
                            <Tag size="small" color="orange">
                                {t('chat.pendingApprovals', { count: hitlCount }, `待审批 ${hitlCount}`)}
                            </Tag>
                        )}
                    </Space>
                </div>
                <div className="chat-header-actions">
                    {conversationId && (
                        <button
                            type="button"
                            className="chat-header-icon"
                            title={t('chat.refreshConversationHint', null, '刷新对话')}
                            aria-label={t('chat.refreshConversation', null, '刷新对话')}
                            onClick={onRefresh}
                        >
                            <IconRefresh aria-hidden="true" />
                        </button>
                    )}
                </div>
            </div>
            <div className="chat-header-tabs" role="tablist" aria-label={t('chat.viewTabs', null, '对话视图')}>
                <button
                    type="button"
                    role="tab"
                    id="chat-view-tab-chat"
                    aria-selected={view === 'chat'}
                    className="chat-view-tab"
                    onClick={() => onViewChange('chat')}
                >
                    {t('chat.viewChat', null, '对话')}
                </button>
                <button
                    type="button"
                    role="tab"
                    id="chat-view-tab-trajectory"
                    aria-selected={view === 'trajectory'}
                    className="chat-view-tab"
                    disabled={!canTrajectory}
                    onClick={() => onViewChange('trajectory')}
                >
                    {t('chat.viewTrajectory', null, '轨迹')}
                </button>
            </div>
        </header>
    );
}
