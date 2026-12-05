package multiagent

import (
	"context"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"cyberstrike-ai/internal/agent"
	"cyberstrike-ai/internal/agentruntime"
	"cyberstrike-ai/internal/config"
	"cyberstrike-ai/internal/mcp"
	"cyberstrike-ai/internal/security"
	"go.uber.org/zap"
)

type nativeExecuteRegistry struct {
	mu           sync.Mutex
	cancel       context.CancelFunc
	note         string
	started      chan struct{}
	unregistered bool
}

func (r *nativeExecuteRegistry) RegisterActiveAgentExecute(_ string, cancel context.CancelFunc) {
	r.mu.Lock()
	r.cancel = cancel
	r.mu.Unlock()
	close(r.started)
}
func (r *nativeExecuteRegistry) UnregisterActiveAgentExecute(string) {
	r.mu.Lock()
	r.unregistered = true
	r.mu.Unlock()
}
func (r *nativeExecuteRegistry) AbortActiveAgentExecute(_, note string) bool {
	r.mu.Lock()
	r.note = note
	c := r.cancel
	r.mu.Unlock()
	if c == nil {
		return false
	}
	c()
	return true
}
func (r *nativeExecuteRegistry) TakeAgentExecuteAbortNote(string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	note := r.note
	r.note = ""
	return note
}

func nativeExecuteFixture(t *testing.T) *piRun {
	t.Helper()
	if _, err := exec.LookPath(security.DefaultExecShell); err != nil {
		t.Skip("pwsh not installed")
	}
	cfg := &config.Config{}
	cfg.MultiAgent.Runtime.ReductionRootDir = t.TempDir()
	cfg.Agent.ShellNoOutputTimeoutSeconds = -1
	srv := mcp.NewServer(zap.NewNop())
	ag := agent.NewAgent(&cfg.OpenAI, &cfg.Agent, srv, nil, zap.NewNop(), 2)
	return &piRun{cfg: cfg, ag: ag, conversationID: "fixture"}
}

func TestPiNativeExecuteUsesCurrentToolCancellationRegistry(t *testing.T) {
	r := nativeExecuteFixture(t)
	registry := &nativeExecuteRegistry{started: make(chan struct{})}
	parent, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ctx := mcp.WithAgentExecuteRunRegistry(parent, registry)
	done := make(chan agentruntime.ToolResult, 1)
	go func() {
		result, err := r.executePiLocal(ctx, agentruntime.ToolCall{Name: "execute", Arguments: map[string]any{"command": "Start-Sleep -Seconds 30"}})
		if err != nil {
			result.Content = err.Error()
			result.IsError = true
		}
		done <- result
	}()
	select {
	case <-registry.started:
	case <-parent.Done():
		t.Fatal("execute was not registered")
	}
	if !registry.AbortActiveAgentExecute("fixture", "inspect existing evidence instead") {
		t.Fatal("cancel not accepted")
	}
	select {
	case result := <-done:
		if !result.IsError || !strings.Contains(result.Content, "inspect existing evidence instead") {
			t.Fatalf("cancel result: %+v", result)
		}
	case <-parent.Done():
		t.Fatal("execute did not stop")
	}
	if parent.Err() != nil {
		t.Fatal("tool cancellation canceled the parent task")
	}
	registry.mu.Lock()
	defer registry.mu.Unlock()
	if !registry.unregistered {
		t.Fatal("cancel hook leaked")
	}
}

func TestPiNativeExecuteStopsAfterConfiguredIdleTimeout(t *testing.T) {
	r := nativeExecuteFixture(t)
	r.cfg.Agent.ShellNoOutputTimeoutSeconds = 1
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result, err := r.executePiLocal(ctx, agentruntime.ToolCall{Name: "execute", Arguments: map[string]any{"command": "Start-Sleep -Seconds 30"}})
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError || !strings.Contains(result.Content, "without stdout/stderr") {
		t.Fatalf("idle timeout lost: %+v", result)
	}
	if ctx.Err() != nil {
		t.Fatal("idle timeout depended on parent deadline")
	}
}

// TestPiNativeExecuteUsesPwshPlainTextUTF8 验证 native execute 默认走 pwsh，
// 且与 exec 共用纯文本（无 ANSI）与 UTF-8 前言。
func TestPiNativeExecuteUsesPwshPlainTextUTF8(t *testing.T) {
	r := nativeExecuteFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	result, err := r.executePiLocal(ctx, agentruntime.ToolCall{Name: "execute", Arguments: map[string]any{
		"command": `Write-Host '彩色文本' -ForegroundColor Red; Write-Output '中文输出'; $PSVersionTable.PSVersion.Major`,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError {
		t.Fatalf("unexpected failure: %+v", result)
	}
	if strings.Contains(result.Content, "Exception") {
		t.Fatalf("PowerShell exception noise in output: %q", result.Content)
	}
	if strings.Contains(result.Content, "\x1b[") {
		t.Fatalf("ANSI escape leaked in plain-text mode: %q", result.Content)
	}
	if !strings.Contains(result.Content, "彩色文本") || !strings.Contains(result.Content, "中文输出") {
		t.Fatalf("UTF-8/color handling broken: %q", result.Content)
	}
	if !strings.Contains(strings.TrimSpace(result.Content), "7") {
		t.Fatalf("expected PowerShell 7 major version: %q", result.Content)
	}
}

// TestPiNativeExecuteTimeoutParameter 验证 native execute 的 timeout 参数（秒）。
func TestPiNativeExecuteTimeoutParameter(t *testing.T) {
	r := nativeExecuteFixture(t)
	start := time.Now()
	result, err := r.executePiLocal(context.Background(), agentruntime.ToolCall{Name: "execute", Arguments: map[string]any{
		"command": "Write-Output 'before-sleep'; Start-Sleep -Seconds 30",
		"timeout": float64(1),
	}})
	elapsed := time.Since(start)
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError {
		t.Fatalf("expected timeout error: %+v", result)
	}
	if elapsed > 10*time.Second {
		t.Fatalf("timeout not enforced, elapsed=%s", elapsed)
	}
	if !strings.Contains(result.Content, "命令执行超时") {
		t.Fatalf("missing timeout message: %q", result.Content)
	}
	if !strings.Contains(result.Content, "before-sleep") {
		t.Fatalf("partial output should be preserved: %q", result.Content)
	}
}

// TestPiNativeExecuteRejectsMissingShell 验证默认 pwsh 缺失时给出可读错误而非裸 exec 错误。
func TestPiNativeExecuteRejectsMissingShell(t *testing.T) {
	r := nativeExecuteFixture(t)
	_, err := r.executePiLocal(context.Background(), agentruntime.ToolCall{Name: "execute", Arguments: map[string]any{
		"command": "Write-Output hi",
		"shell":   "definitely-not-a-shell-xyz",
	}})
	if err == nil || !strings.Contains(err.Error(), "未找到 shell 可执行文件") {
		t.Fatalf("expected missing-shell error, got %v", err)
	}
}
