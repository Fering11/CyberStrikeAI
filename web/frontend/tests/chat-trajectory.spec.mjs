import { test, expect, ready, CONVERSATION } from './fixtures.mjs';

const details = [
    { id: 'pd-iter', eventType: 'iteration', message: '第 1 轮', data: { iteration: 1, agentName: 'main' }, createdAt: '2026-11-01T08:00:01Z' },
    { id: 'pd-think', eventType: 'thinking', message: '先确认示例范围，再收集证据。', data: { streamId: 's1' }, createdAt: '2026-11-01T08:00:01Z' },
    { id: 'pd-call', eventType: 'tool_call', message: '', data: { toolName: 'read_file', toolCallId: 'tc-1', agentName: 'main', argumentsObj: { path: 'fixture.txt' } }, createdAt: '2026-11-01T08:00:02Z' },
    { id: 'pd-res', eventType: 'tool_result', message: 'fixture evidence', data: { toolName: 'read_file', toolCallId: 'tc-1', agentName: 'main', success: true, result: 'fixture evidence', _payloadDeferred: true }, createdAt: '2026-11-01T08:00:04Z' },
    { id: 'pd-usage', eventType: 'agent_usage_summary', message: '', data: { agentName: 'main', modelCalls: 2, totalTokens: 1024 }, createdAt: '2026-11-01T08:00:05Z' }
];

function conversationFixture() {
    return {
        ...CONVERSATION,
        messages: [
            CONVERSATION.messages[0],
            { ...CONVERSATION.messages[1], processDetails: details }
        ]
    };
}

test('chat and trajectory tabs switch, filter and inspect records', async ({ page, mockApi }) => {
    mockApi.respond('GET', '/api/agent-loop/tasks', { json: { tasks: [] } });
    mockApi.respond('GET', `/api/conversations/${CONVERSATION.id}`, { json: conversationFixture() });
    mockApi.respond('GET', '/api/process-details/pd-res', {
        json: { processDetail: { id: 'pd-res', eventType: 'tool_result', message: 'fixture evidence', data: { result: 'fixture evidence' } } }
    });

    await page.goto(`/static/app/#/chat?conversation=${CONVERSATION.id}`);
    const main = await ready(page);

    const chatTab = main.getByRole('tab', { name: '对话', exact: true });
    const trajectoryTab = main.getByRole('tab', { name: '轨迹', exact: true });
    await expect(chatTab).toHaveAttribute('aria-selected', 'true');
    await expect(main.locator('.chat-msg-user')).toBeVisible();

    await trajectoryTab.click();
    await expect(page).toHaveURL(/view=trajectory/);
    await expect(trajectoryTab).toHaveAttribute('aria-selected', 'true');
    await expect(main.locator('.chat-messages')).toHaveCount(0);

    await expect(main.locator('.trajectory-turn-label')).toHaveText('第 1 轮');
    await expect(main.locator('.trajectory-row')).toHaveCount(6);
    await expect(main.locator('.trajectory-row[data-kind="user"]')).toContainText('用户消息');
    await expect(main.locator('.trajectory-row[data-kind="think"]')).toContainText('先确认示例范围');
    const toolRow = main.locator('.trajectory-row[data-kind="tool"]');
    await expect(toolRow).toContainText('read_file');
    await expect(toolRow).toContainText('完成');
    await expect(toolRow).toContainText('2.0s');
    await expect(main.locator('.trajectory-row[data-kind="message"]')).toContainText('已记录示例范围');

    // Search narrows the ledger and keeps the original total in the counter.
    const search = main.getByRole('textbox', { name: '搜索轨迹' });
    await search.fill('read_file');
    await expect(main.locator('.trajectory-row')).toHaveCount(1);
    await expect(main.locator('.trajectory-count')).toContainText('1 / 6');
    await search.fill('');
    await expect(main.locator('.trajectory-row')).toHaveCount(6);

    // Whole-list fold keeps headers and restores every row.
    await main.getByRole('button', { name: '折叠全部' }).click();
    await expect(main.locator('.trajectory-row')).toHaveCount(0);
    await expect(main.locator('.trajectory-turn-label')).toBeVisible();
    await main.getByRole('button', { name: '展开全部' }).click();
    await expect(main.locator('.trajectory-row')).toHaveCount(6);

    // The inspector shows recorded input/output and can pull the deferred payload.
    await toolRow.click();
    const sheet = page.locator('.trajectory-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('轨迹详情', { exact: true })).toBeVisible();
    await expect(sheet.locator('.trajectory-detail-head')).toContainText('read_file');
    await expect(sheet.locator('.trajectory-section').filter({ hasText: '输入' })).toContainText('"path": "fixture.txt"');
    await expect(sheet.locator('.trajectory-section').filter({ hasText: '输出' })).toContainText('fixture evidence');
    await sheet.getByRole('button', { name: '加载完整记录' }).click();
    await expect(sheet.locator('.trajectory-section').filter({ hasText: '原始记录' })).toContainText('tool_result');
    await page.keyboard.press('Escape');
    await expect(page.locator('.trajectory-detail')).toHaveCount(0);

    await chatTab.click();
    await expect(page).not.toHaveURL(/view=trajectory/);
    await expect(main.locator('.chat-msg-user')).toBeVisible();
});

test('trajectory view restores from the URL and shows an empty state without records', async ({ page, mockApi }) => {
    mockApi.respond('GET', '/api/agent-loop/tasks', { json: { tasks: [] } });
    mockApi.respond('GET', `/api/conversations/${CONVERSATION.id}`, {
        json: { ...CONVERSATION, messages: [CONVERSATION.messages[0]] }
    });

    await page.goto(`/static/app/#/chat?conversation=${CONVERSATION.id}&view=trajectory`);
    const main = await ready(page);
    await expect(main.getByRole('tab', { name: '轨迹', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(main.locator('.trajectory-row[data-kind="user"]')).toHaveCount(1);
    await expect(main.locator('.trajectory-row[data-kind="message"]')).toHaveCount(0);
    await expect(main.locator('.trajectory-row')).toHaveCount(1);
});

test('trajectory keeps the live run rows until stored history replaces them', async ({ page, mockApi }) => {
    const path = `/api/conversations/${CONVERSATION.id}`;
    let releaseHistory;
    const historyGate = new Promise(resolve => { releaseHistory = resolve; });
    mockApi.respond('GET', '/api/agent-loop/tasks', { json: { tasks: [] } });
    mockApi.respond('GET', path, { json: { ...CONVERSATION, messages: [] } });
    mockApi.respond('POST', '/api/agent/stream', () => {
        mockApi.respond('GET', path, async () => {
            await historyGate;
            return { json: conversationFixture() };
        });
        const events = [
            { type: 'conversation', data: { conversationId: CONVERSATION.id } },
            { type: 'thinking_stream_start', data: { streamId: 'live-think' } },
            { type: 'thinking_stream_delta', message: '正在核对示例范围。', data: { streamId: 'live-think', accumulated: '正在核对示例范围。' } },
            { type: 'tool_call', message: '', data: { toolName: 'read_file', toolCallId: 'live-call', agentName: 'main', argumentsObj: { path: 'fixture.txt' } } },
            { type: 'tool_result', message: 'fixture evidence', data: { toolName: 'read_file', toolCallId: 'live-call', agentName: 'main', success: true, result: 'fixture evidence' } },
            { type: 'response_delta', message: '本轮完成。', data: { accumulated: '本轮完成。' } }
        ];
        return { contentType: 'text/event-stream; charset=utf-8', body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') };
    });

    await page.goto(`/static/app/#/chat?conversation=${CONVERSATION.id}&view=trajectory`);
    const main = await ready(page);
    const input = main.getByRole('textbox', { name: '对话内容', exact: true });
    try {
        await input.fill('检查示例文件');
        await main.getByRole('button', { name: /发送$/ }).click();
        const liveTurn = main.locator('.trajectory-turn').last();
        await expect(liveTurn.locator('.trajectory-turn-prompt')).toHaveText('进行中的一轮');
        await expect(liveTurn.locator('.trajectory-row[data-kind="think"]')).toContainText('正在核对示例范围');
        await expect(liveTurn.locator('.trajectory-row[data-kind="tool"]')).toContainText('read_file');
        await expect(liveTurn.locator('.trajectory-row[data-kind="tool"]')).toContainText('完成');
        await expect(liveTurn.locator('.trajectory-row[data-kind="message"]')).toContainText('本轮完成');
    } finally {
        releaseHistory();
    }
    await expect(main.locator('.trajectory-turn-label')).toHaveCount(1);
    await expect(main.locator('.trajectory-turn-label')).toHaveText('第 1 轮');
    await expect(main.locator('.trajectory-row[data-kind="user"]')).toHaveText(/仅整理 localhost 示例范围/);
    await expect(main.locator('.trajectory-row')).toHaveCount(6);
});
