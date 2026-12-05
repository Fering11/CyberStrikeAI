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
    conversation, mode, hitlCount, conversationId, narrow, onToggleSidebar, onRefresh
}) {
    const t = useT();
    const modeTag = MODE_TAG[mode] || MODE_TAG.single;
    const title = conversation?.title || t('chat.newChat', null, '新对话');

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
                <h3 className="chat-title" title={title}>{title}</h3>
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
        </header>
    );
}
