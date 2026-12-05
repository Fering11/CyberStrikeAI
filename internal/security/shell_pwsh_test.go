package security

import (
	"context"
	"os/exec"
	"strings"
	"testing"
	"time"

	"cyberstrike-ai/internal/mcp"
)

func TestIsPwshShell(t *testing.T) {
	cases := map[string]bool{
		"pwsh":                                   true,
		"pwsh.exe":                               true,
		`C:\Program Files\PowerShell\7\pwsh.exe`: true,
		"/usr/bin/pwsh":                          true,
		"powershell":                             true,
		"PowerShell.EXE":                         true,
		"sh":                                     false,
		"bash":                                   false,
		"/bin/sh":                                false,
		"":                                       false,
	}
	for shell, want := range cases {
		if got := IsPwshShell(shell); got != want {
			t.Errorf("IsPwshShell(%q) = %v, want %v", shell, got, want)
		}
	}
}

func TestBuildShellInvocation(t *testing.T) {
	bin, args := BuildShellInvocation("pwsh", "Get-Date")
	if bin != "pwsh" {
		t.Fatalf("bin = %q", bin)
	}
	joined := strings.Join(args, " ")
	for _, want := range []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Get-Date"} {
		if !strings.Contains(joined, want) {
			t.Errorf("pwsh args missing %q: %v", want, args)
		}
	}
	if args[len(args)-1] != "Get-Date" {
		t.Errorf("command must be the last pwsh arg: %v", args)
	}

	bin, args = BuildShellInvocation("sh", "ls -la")
	if bin != "sh" || len(args) != 2 || args[0] != "-c" || args[1] != "ls -la" {
		t.Fatalf("posix invocation = %q %v", bin, args)
	}
}

func TestPreparePwshCommandIsPlainTextUTF8(t *testing.T) {
	got := PreparePwshCommand("Get-Date")
	for _, want := range []string{
		"$PSStyle.OutputRendering = 'PlainText'",
		"$env:NO_COLOR = '1'",
		"$env:CLICOLOR = '0'",
		"$env:FORCE_COLOR = '0'",
		"$env:TERM = 'dumb'",
		"[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
		"$OutputEncoding = [Console]::OutputEncoding",
		"Get-Date",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("preamble missing %q:\n%s", want, got)
		}
	}
	// PowerShell 不适用 POSIX 包装，不能注入 exec </dev/null 或 sh 后台重定向。
	if strings.Contains(got, "</dev/null") || strings.Contains(got, ">/dev/null 2>&1") {
		t.Errorf("pwsh command must not contain POSIX stdin/background redirects:\n%s", got)
	}
	// $PSStyle.Progress.View 的合法枚举只有 Minimal / Classic，写 Plain 会抛非终止异常。
	if strings.Contains(got, "PSStyle.Progress") {
		t.Errorf("preamble must not touch $PSStyle.Progress (invalid enum pollutes output):\n%s", got)
	}
}

// assertNoPowerShellNoise 断言输出中不含 PowerShell 非终止异常等噪声（前言写错时的典型症状）。
func assertNoPowerShellNoise(t *testing.T, out string) {
	t.Helper()
	for _, bad := range []string{"Exception", "ErrorRecord", "FullyQualifiedErrorId"} {
		if strings.Contains(out, bad) {
			t.Errorf("unexpected PowerShell noise %q in output: %q", bad, out)
		}
	}
}

func TestPrepareCommandForShellRoutes(t *testing.T) {
	if got := PrepareCommandForShell("sh", "echo hi"); !strings.Contains(got, "exec </dev/null") {
		t.Errorf("sh command should keep POSIX non-interactive wrapper: %q", got)
	}
	if got := PrepareCommandForShell("pwsh", "echo hi"); strings.Contains(got, "exec </dev/null") {
		t.Errorf("pwsh command should not use POSIX wrapper: %q", got)
	}
}

func TestParseExecTimeoutSeconds(t *testing.T) {
	cases := []struct {
		in   interface{}
		want int
	}{
		{nil, 0},
		{0, 0},
		{float64(30), 30},
		{int(300), 300},
		{int64(1800), 1800},
		{"45", 45},
		{" 60 ", 60},
		{"-1", -1},
		{"abc", 0},
		{true, 0},
	}
	for _, c := range cases {
		if got := ParseExecTimeoutSeconds(c.in); got != c.want {
			t.Errorf("ParseExecTimeoutSeconds(%#v) = %d, want %d", c.in, got, c.want)
		}
	}
}

// TestPwshPlainTextUTF8Smoke 在装有 pwsh 的机器上验证纯文本与 UTF-8 实际生效。
func TestPwshPlainTextUTF8Smoke(t *testing.T) {
	if _, err := exec.LookPath(DefaultExecShell); err != nil {
		t.Skip("pwsh not installed")
	}
	script := PreparePwshCommand("Write-Output '中文UTF8'; $PSStyle.OutputRendering")
	bin, args := BuildShellInvocation(DefaultExecShell, script)
	out, err := exec.Command(bin, args...).CombinedOutput()
	if err != nil {
		t.Fatalf("pwsh failed: %v\n%s", err, out)
	}
	text := string(out)
	if !strings.Contains(text, "中文UTF8") {
		t.Errorf("UTF-8 round trip broken: %q", text)
	}
	if strings.Contains(text, "\x1b[") {
		t.Errorf("ANSI color escape leaked: %q", text)
	}
	assertNoPowerShellNoise(t, text)
}

// TestExecToolDefaultsToPwshPlainText 验证 exec 默认走 pwsh，且彩色输出被降为纯文本。
func TestExecToolDefaultsToPwshPlainText(t *testing.T) {
	if _, err := exec.LookPath(DefaultExecShell); err != nil {
		t.Skip("pwsh not installed")
	}
	executor, _ := setupTestExecutor(t)

	res, err := executor.executeSystemCommand(context.Background(), map[string]interface{}{
		"command": "Write-Host '彩色文本' -ForegroundColor Red; Write-Output '中文输出'; $PSVersionTable.PSVersion.Major",
	})
	if err != nil {
		t.Fatalf("executeSystemCommand: %v", err)
	}
	if res == nil || res.IsError {
		t.Fatalf("expected success, got %+v", res)
	}
	body := res.Content[0].Text
	assertNoPowerShellNoise(t, body)
	if strings.Contains(body, "\x1b[") {
		t.Errorf("ANSI escape leaked in plain-text mode: %q", body)
	}
	if !strings.Contains(body, "彩色文本") || !strings.Contains(body, "中文输出") {
		t.Errorf("unexpected body (UTF-8/color handling): %q", body)
	}
	if !strings.Contains(strings.TrimSpace(body), "7") {
		t.Errorf("expected PowerShell 7 major version in output: %q", body)
	}
}

// TestExecToolTimeoutParameter 验证 timeout 参数会硬性终止并返回可读的超时说明。
func TestExecToolTimeoutParameter(t *testing.T) {
	if _, err := exec.LookPath(DefaultExecShell); err != nil {
		t.Skip("pwsh not installed")
	}
	executor, _ := setupTestExecutor(t)

	start := time.Now()
	res, err := executor.executeSystemCommand(context.Background(), map[string]interface{}{
		"command": "Write-Output 'before-sleep'; Start-Sleep -Seconds 30",
		"timeout": float64(1),
	})
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("executeSystemCommand: %v", err)
	}
	if res == nil || !res.IsError {
		t.Fatalf("expected timeout error, got %+v", res)
	}
	if elapsed > 10*time.Second {
		t.Errorf("timeout not enforced, elapsed=%s", elapsed)
	}
	body := res.Content[0].Text
	if !strings.Contains(body, "命令执行超时") {
		t.Errorf("missing timeout message: %q", body)
	}
	if !strings.Contains(body, "before-sleep") {
		t.Errorf("partial output should be preserved: %q", body)
	}
}

// TestExecToolPwshSoftWaitStreamsPartialOutput 验证经 MCP CallTool 的软等待路径，
// 在 pwsh 下仍能流式累积部分输出（与 sh 版本的既有测试对应）。
func TestExecToolPwshSoftWaitStreamsPartialOutput(t *testing.T) {
	if _, err := exec.LookPath(DefaultExecShell); err != nil {
		t.Skip("pwsh not installed")
	}
	executor, server := setupTestExecutor(t)
	server.ConfigureToolWaitTimeoutSeconds(1)
	mcp.RegisterExecutionControlTools(server, nil)
	server.RegisterTool(mcp.Tool{Name: "exec", InputSchema: map[string]interface{}{"type": "object"}}, func(ctx context.Context, args map[string]interface{}) (*mcp.ToolResult, error) {
		return executor.ExecuteTool(ctx, "exec", args)
	})

	result, executionID, err := server.CallTool(context.Background(), "exec", map[string]interface{}{
		"command": `1..4 | ForEach-Object { "partial-$_"; Start-Sleep -Milliseconds 300 }; Start-Sleep -Seconds 5`,
	})
	if err != nil {
		t.Fatalf("CallTool exec: %v", err)
	}
	if executionID == "" || result == nil || !result.IsError {
		t.Fatalf("expected soft wait timeout, id=%q result=%#v", executionID, result)
	}
	status, _, err := server.CallTool(context.Background(), "get_tool_execution", map[string]interface{}{
		"execution_id":             executionID,
		"include_partial_output":   true,
		"partial_output_max_bytes": 4096,
	})
	if err != nil {
		t.Fatalf("get_tool_execution: %v", err)
	}
	body := mcp.ToolResultPlainText(status)
	if !strings.Contains(body, `"status": "running"`) {
		t.Fatalf("expected running execution, got: %s", body)
	}
	if !strings.Contains(body, "partial-") {
		t.Fatalf("expected pwsh partial output in execution status, got: %s", body)
	}
	server.CancelToolExecution(executionID)
}
