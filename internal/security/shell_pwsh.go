package security

import (
	"context"
	"fmt"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// DefaultExecShell 是 exec 工具的默认 shell：PowerShell 7（可执行文件 pwsh）。
// 注意：这不是 Windows PowerShell 5.1（powershell.exe），也不是 sh/bash/cmd。
const DefaultExecShell = "pwsh"

// pwshPreamble 是每条 exec 命令前面注入的 PowerShell 前言，保证：
//   - 纯文本输出：PlainText 渲染 + NO_COLOR/CLICOLOR/FORCE_COLOR 关闭，TERM=dumb；
//   - UTF-8：控制台输出编码与 $OutputEncoding 均设为无 BOM 的 UTF-8；
//   - 非交互：不弹确认、不显示进度条。
//
// $PSStyle 仅在 PowerShell 7.2+ 存在，低版本为 $null，故先判空。
// 不要设置 $PSStyle.Progress.View：其枚举只有 Minimal / Classic，进度条已由
// $ProgressPreference='SilentlyContinue' 抑制，多余的赋值会抛非终止异常污染输出。
const pwshPreamble = `$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$ConfirmPreference = 'None'
if ($null -ne $PSStyle) {
    $PSStyle.OutputRendering = 'PlainText'
}
$env:NO_COLOR = '1'
$env:CLICOLOR = '0'
$env:CLICOLOR_FORCE = '0'
$env:FORCE_COLOR = '0'
$env:TERM = 'dumb'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding`

// IsPwshShell 判断 shell 是否为 PowerShell（pwsh / pwsh.exe / powershell）。
func IsPwshShell(shell string) bool {
	name := strings.ToLower(strings.TrimSpace(shell))
	if name == "" {
		return false
	}
	name = strings.TrimSuffix(filepath.Base(name), ".exe")
	switch name {
	case "pwsh", "powershell":
		return true
	default:
		return false
	}
}

// BuildShellInvocation 返回 shell 可执行文件与其固定参数。
// pwsh 使用 -Command（配合 -NoLogo/-NoProfile/-NonInteractive 避免加载用户配置与交互）；
// 不传 -ExecutionPolicy：该参数仅 Windows 有效，且 -Command 内联执行不受执行策略约束。
// 其他 POSIX shell 保持 "-c"。command 为已准备好的完整命令。
// 导出给 native execute 等宿主工具复用，保证所有 shell 入口行为一致。
func BuildShellInvocation(shell, command string) (string, []string) {
	if IsPwshShell(shell) {
		return shell, []string{
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-Command", command,
		}
	}
	return shell, []string{"-c", command}
}

// PreparePwshCommand 为 PowerShell 命令注入无颜色/UTF-8/非交互前言。
// PowerShell 的 & 是调用运算符而非后台符号，因此不做后台 IO 重定向改写。
func PreparePwshCommand(command string) string {
	if strings.TrimSpace(command) == "" {
		return command
	}
	return pwshPreamble + "\n" + command
}

// PrepareCommandForShell 按 shell 类型准备命令：pwsh 注入 PowerShell 前言，
// 其他 shell 沿用 POSIX 非交互包装与后台 IO 重定向。
func PrepareCommandForShell(shell, command string) string {
	if IsPwshShell(shell) {
		return PreparePwshCommand(command)
	}
	return PrepareShellCommandForExecute(command)
}

// StartManagedBackgroundCommand 启动受本轮任务托管的后台命令（行为与 StartManagedBackground 一致），
// 但按 shell 类型选择 -Command / -c，并对 pwsh 注入非交互、无颜色、UTF-8 前言。
func StartManagedBackgroundCommand(ctx context.Context, shell, command, dir string) (*ShellSession, error) {
	if ProcessScopeFromContext(ctx) == nil {
		return nil, ErrBackgroundNeedsTask
	}
	bin, args := BuildShellInvocation(shell, PrepareCommandForShell(shell, command))
	cmd := exec.Command(bin, args...)
	cmd.Dir = dir
	ConfigureShellCmdForAgentExecute(cmd)
	// Nil output streams use /dev/null; background output cannot hold tool pipes.
	session, err := StartShellSessionContext(ctx, cmd)
	if err != nil {
		return nil, err
	}
	go func() { _ = session.Wait() }()
	return session, nil
}

// ParseExecTimeoutSeconds 解析 exec/execute 的 timeout 参数（秒，宽容接受 JSON number/字符串）。
// 0 或未提供 => 使用全局默认（agent.tool_timeout_minutes）；-1 => 不额外限制本次调用；>0 => 该秒数。
func ParseExecTimeoutSeconds(v interface{}) int {
	switch value := v.(type) {
	case nil:
		return 0
	case int:
		return value
	case int64:
		return int(value)
	case float64:
		return int(value)
	case string:
		s := strings.TrimSpace(value)
		if s == "" {
			return 0
		}
		n, err := strconv.Atoi(s)
		if err != nil {
			return 0
		}
		return n
	default:
		return 0
	}
}

// FormatExecTimeoutMessage 生成超时终止的可读结果（含已产生的部分输出）。
func FormatExecTimeoutMessage(timeoutSeconds int, output string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "命令执行超时：超过 %d 秒未完成，已终止整个进程树。", timeoutSeconds)
	b.WriteString("\n\n如需更长执行时间，请显式增大 timeout 参数；长时任务建议改为后台运行。")
	if out := strings.TrimSpace(output); out != "" {
		fmt.Fprintf(&b, "\n\n已产生的输出:\n%s", out)
	}
	return b.String()
}
