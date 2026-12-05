import {
    test, expect, visit, screenshot, label, conversationListFixture,
    CONVERSATION
} from './fixtures.mjs';

const SECOND_CONVERSATION = {
    ...CONVERSATION,
    id: 'fixture-conversation-ssh',
    title: 'ssh 巡检测试环境',
    messages: [
        { id: 'fixture-ssh-user', role: 'user', content: 'ssh 检查 localhost 示例容器状态', createdAt: '2026-11-01T14:44:10Z' }
    ]
};

function runningTasks(now = Date.now()) {
    return [
        {
            runId: 'fixture-active-1',
            conversationId: CONVERSATION.id,
            title: '查看示例域名归属情况',
            status: 'running',
            startedAt: new Date(now - 125_000).toISOString()
        },
        {
            runId: 'fixture-active-2',
            conversationId: SECOND_CONVERSATION.id,
            title: SECOND_CONVERSATION.title,
            status: 'running',
            startedAt: new Date(now - 63_000).toISOString()
        }
    ];
}

function mockTwoConversations(mockApi) {
    mockApi.respond('GET', '/api/conversations', (_, url) => ({
        json: conversationListFixture([CONVERSATION, SECOND_CONVERSATION], url)
    }));
    mockApi.respond('GET', `/api/conversations/${SECOND_CONVERSATION.id}`, { json: SECOND_CONVERSATION });
    mockApi.respond('GET', `/api/conversations/${SECOND_CONVERSATION.id}/plan-tasks`, {
        json: { tasks: [], total: 0, completed: 0, running: false }
    });
}

test('header task chips: placement, 4-char title, elapsed time, jump and empty state', async ({ page, mockApi }, testInfo) => {
    mockTwoConversations(mockApi);
    let tasks = runningTasks();
    mockApi.respond('GET', '/api/agent-loop/tasks', () => ({ json: { tasks } }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await visit(page, 'chat');
    const bar = page.locator('.cs-header .chat-active-tasks');
    const chips = bar.locator('.chat-task-chip');
    await expect(bar).toBeVisible();
    await expect(chips).toHaveCount(2);

    // Placed beside 工作台/对话, not inside the transcript pane.
    const [crumbBox, barBox, messagesBox] = await Promise.all([
        page.locator('.cs-header-crumb').boundingBox(),
        bar.boundingBox(),
        page.locator('.chat-messages').boundingBox()
    ]);
    expect(barBox.x).toBeGreaterThan(crumbBox.x + crumbBox.width - 1);
    expect(barBox.y + barBox.height).toBeLessThan(messagesBox.y);

    // Running chip: green tint, spinner, 4-char title, mm:ss elapsed.
    const first = chips.nth(0);
    await expect(first).toHaveAttribute('data-state', 'running');
    await expect(first.locator('.chat-task-chip-spinner')).toBeVisible();
    await expect(first.locator('.chat-task-chip-title')).toHaveText('查看示例…');
    await expect(first.locator('.chat-task-chip-title')).toHaveAttribute('title', '查看示例域名归属情况');
    await expect(first.locator('.chat-task-chip-time')).toHaveText(/^\d{2}:\d{2}$/);
    await expect(first).toHaveAttribute('aria-label', new RegExp(label('tasks.statusRunning', '执行中')));
    const firstBackground = await first.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(firstBackground).not.toBe('rgba(0, 0, 0, 0)');

    const overflow = await page.evaluate(() => {
        const root = document.documentElement;
        const content = document.querySelector('#main-content');
        return Math.max(root.scrollWidth - root.clientWidth, content ? content.scrollWidth - content.clientWidth : 0);
    });
    expect(overflow).toBeLessThanOrEqual(1);
    await screenshot(page, testInfo, 'chat-header-task-chips');

    // Clicking a chip jumps to that conversation and marks it current.
    await chips.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`#/chat\\?conversation=${SECOND_CONVERSATION.id}$`));
    await expect(page.locator(`.chat-task-chip[data-conversation-id="${SECOND_CONVERSATION.id}"]`)).toHaveAttribute('data-current', 'true');

    tasks = [];
    await page.locator('.chat-header').getByRole('button', { name: label('chat.refreshConversation', '刷新对话') }).click();
    await expect(page.locator('.cs-header .chat-active-tasks')).toHaveCount(0);
    expect(mockApi.writes()).toEqual([]);
});

test('waiting approval turns the chip red; finished states stop spinning', async ({ page, mockApi }) => {
    mockTwoConversations(mockApi);
    const now = Date.now();
    mockApi.respond('GET', '/api/agent-loop/tasks', {
        json: {
            tasks: [
                ...runningTasks(now),
                {
                    runId: 'fixture-waiting',
                    conversationId: CONVERSATION.id,
                    title: '等待审批',
                    status: 'waiting_approval',
                    startedAt: new Date(now - 30_000).toISOString()
                },
                {
                    runId: 'fixture-done',
                    conversationId: CONVERSATION.id,
                    title: '已完成任务',
                    status: 'completed',
                    startedAt: new Date(now - 900_000).toISOString()
                }
            ]
        }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await visit(page, 'chat');
    const chips = page.locator('.chat-task-chip');
    await expect(chips).toHaveCount(4);

    const waiting = page.locator('.chat-task-chip[data-state="waiting"]');
    await expect(waiting).toHaveCount(1);
    await expect(waiting.locator('.chat-task-chip-spinner')).toBeVisible();
    await expect(waiting).toHaveAttribute('aria-label', new RegExp(label('tasks.statusWaitingApproval', '待审批')));
    const [waitingBg, runningBg] = await Promise.all([
        waiting.evaluate(el => getComputedStyle(el).backgroundColor),
        page.locator('.chat-task-chip[data-state="running"]').first().evaluate(el => getComputedStyle(el).backgroundColor)
    ]);
    expect(waitingBg).not.toBe(runningBg);

    const done = page.locator('.chat-task-chip[data-state="done"]');
    await expect(done).toHaveCount(1);
    await expect(done.locator('.chat-task-chip-spinner')).toBeHidden();
});

test('many conversations scroll horizontally and the strip stays hidden on narrow screens', async ({ page, mockApi }) => {
    mockTwoConversations(mockApi);
    const now = Date.now();
    const tasks = Array.from({ length: 14 }, (_, index) => ({
        runId: `fixture-many-${index}`,
        conversationId: `fixture-conversation-${index}`,
        title: `并行任务 ${index + 1}`,
        status: 'running',
        startedAt: new Date(now - (index + 1) * 60_000).toISOString()
    }));
    mockApi.respond('GET', '/api/agent-loop/tasks', { json: { tasks } });

    await page.setViewportSize({ width: 1440, height: 900 });
    await visit(page, 'chat');
    const bar = page.locator('.cs-header .chat-active-tasks');
    await expect(bar.locator('.chat-task-chip')).toHaveCount(14);
    const scrollable = await bar.evaluate(el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(scrollable.scrollWidth).toBeGreaterThan(scrollable.clientWidth + 4);

    await page.setViewportSize({ width: 390, height: 900 });
    await expect(bar).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
});

test('a background conversation waiting for approval turns red without switching to it', async ({ page, mockApi }) => {
    mockTwoConversations(mockApi);
    mockApi.respond('GET', '/api/agent-loop/tasks', { json: { tasks: runningTasks() } });
    mockApi.respond('GET', '/api/hitl/pending', () => ({
        json: {
            items: [{
                id: 'fixture-background-approval',
                interruptId: 'fixture-background-approval',
                conversationId: SECOND_CONVERSATION.id,
                toolName: 'execute',
                mode: 'approval',
                createdAt: new Date().toISOString()
            }]
        }
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await visit(page, `chat?conversation=${CONVERSATION.id}`);
    const currentChip = page.locator(`.chat-task-chip[data-conversation-id="${CONVERSATION.id}"]`);
    const backgroundChip = page.locator(`.chat-task-chip[data-conversation-id="${SECOND_CONVERSATION.id}"]`);
    await expect(currentChip).toHaveAttribute('data-state', 'running');
    await expect(backgroundChip).toHaveAttribute('data-state', 'waiting');
    await expect(backgroundChip.locator('.chat-task-chip-spinner')).toBeVisible();

    const [runningBg, waitingBg] = await Promise.all([
        currentChip.evaluate(el => getComputedStyle(el).backgroundColor),
        backgroundChip.evaluate(el => getComputedStyle(el).backgroundColor)
    ]);
    expect(waitingBg).not.toBe(runningBg);

    // Still on the first conversation: the red state came from the global poll, not the dock.
    await expect(page).toHaveURL(new RegExp(`#/chat\\?conversation=${CONVERSATION.id}$`));
    await expect(page.locator('.chat-hitl-card')).toHaveCount(0);
});
