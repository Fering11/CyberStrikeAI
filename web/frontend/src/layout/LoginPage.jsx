import { useRef, useState } from 'react';
import { Banner, Button, Card, Checkbox, Form, Typography } from '@douyinfe/semi-ui';
import { IconArticle, IconBranch, IconBriefcase, IconLock, IconShield, IconUser } from '@douyinfe/semi-icons';
import { useAuth } from '../lib/auth';
import { useT } from '../lib/i18n';
import { errorMessage } from '../lib/http';
import { clearCredential, isVaultSupported, saveCredential } from '../lib/credential-vault';
import { readLoginPrefs, writeLoginPrefs } from '../lib/login-prefs';

const { Title, Text, Paragraph } = Typography;

export default function LoginPage() {
    const { login, autoLoginFailed } = useAuth();
    const t = useT();
    const prefs = useRef(readLoginPrefs()).current;
    const vaultReady = isVaultSupported();

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(
        autoLoginFailed ? t('login.autoLoginFailed', null, '自动登录失败，已清除保存的密码，请重新输入') : ''
    );
    const [rememberPassword, setRememberPassword] = useState(Boolean(prefs.rememberPassword && vaultReady));
    const [autoLogin, setAutoLogin] = useState(Boolean(prefs.autoLogin && vaultReady));

    function toggleRemember(next) {
        setRememberPassword(next);
        if (!next) setAutoLogin(false);
    }

    function toggleAutoLogin(next) {
        setAutoLogin(next);
        if (next) setRememberPassword(true);
    }

    async function submit(values) {
        setLoading(true);
        setError('');
        const username = String(values.username || '').trim();
        const password = String(values.password || '');
        try {
            await login(username, password);
        } catch (err) {
            setError(errorMessage(err, t('login.loginFailed', null, '登录失败')));
            setLoading(false);
            return;
        }

        // 登录成功后再落盘，避免错误密码覆盖已保存的有效凭据
        try {
            const persist = Boolean(rememberPassword && vaultReady);
            if (persist) await saveCredential(username, password);
            else await clearCredential();
            writeLoginPrefs({
                username,
                rememberPassword: persist,
                autoLogin: Boolean(autoLogin && persist)
            });
        } catch (err) {
            console.warn('保存登录凭据失败:', err);
        }
        setLoading(false);
    }

    return (
        <main className="cs-login-page">
            <section className="cs-login-story">
                <div className="cs-login-brand">
                    <img src="/static/logo.png" alt="" className="cs-login-logo" />
                    <span className="cs-brand-name">CyberStrike<span>AI</span></span>
                </div>
                <div className="cs-login-intro">
                    <span className="cs-login-emblem" aria-hidden="true"><IconShield size="extra-large" /></span>
                    <Title heading={1} className="cs-login-headline">{t('login.headline', null, '让每一次探索，都有据可循。')}</Title>
                    <Paragraph type="tertiary">{t('login.intro', null, '从目标梳理到证据归档，在一个工作台中完成你的安全研究。')}</Paragraph>
                    <div className="cs-login-features">
                        <div className="cs-login-feature"><IconBriefcase size="large" /><div><strong>{t('login.projectTitle', null, '围绕项目协作')}</strong>{t('login.projectHint', null, '跨会话共享目标、上下文与研究进展')}</div></div>
                        <div className="cs-login-feature"><IconBranch size="large" /><div><strong>{t('login.assessmentTitle', null, '让探索持续推进')}</strong>{t('login.assessmentHint', null, '规划、执行与人工复核，始终保持可控')}</div></div>
                        <div className="cs-login-feature"><IconArticle size="large" /><div><strong>{t('login.evidenceTitle', null, '以证据支撑结论')}</strong>{t('login.evidenceHint', null, '保留发现、来源与验收记录')}</div></div>
                    </div>
                </div>
                <Text type="tertiary" size="small">{t('login.platformTagline', null, 'AI 驱动的安全研究工作台')}</Text>
            </section>
            <section className="cs-login-form-panel">
                <Card className="cs-login-card" bordered={false}>
                    <Title heading={2} className="cs-login-form-heading">{t('login.welcome', null, '欢迎回来')}</Title>
                    <Text type="tertiary">{t('login.welcomeHint', null, '登录你的安全工作台，继续探索。')}</Text>
                    <Form onSubmit={submit} className="cs-login-form" initValues={{ username: prefs.username }}>
                        {error && <Banner type="danger" description={error} closeIcon={null} className="cs-error-banner" />}
                        <Form.Input
                            field="username"
                            label={t('login.username', null, '用户名')}
                            prefix={<IconUser />}
                            placeholder={t('login.usernamePlaceholder', null, '请输入用户名')}
                            size="large"
                            autoComplete="username"
                            rules={[{ required: true, message: t('login.usernameRequired', null, '请输入用户名') }]}
                        />
                        <Form.Input
                            field="password"
                            label={t('login.password', null, '密码')}
                            prefix={<IconLock />}
                            type="password"
                            size="large"
                            autoComplete="current-password"
                            placeholder={t('login.passwordPlaceholder', null, '请输入密码')}
                            rules={[{ required: true, message: t('login.passwordRequired', null, '请输入密码') }]}
                        />
                        <div className="cs-login-options">
                            <Checkbox
                                checked={rememberPassword}
                                disabled={!vaultReady}
                                onChange={event => toggleRemember(Boolean(event.target.checked))}
                            >
                                {t('login.rememberPassword', null, '记住密码')}
                            </Checkbox>
                            <Checkbox
                                checked={autoLogin}
                                disabled={!vaultReady}
                                onChange={event => toggleAutoLogin(Boolean(event.target.checked))}
                            >
                                {t('login.autoLogin', null, '自动登录')}
                            </Checkbox>
                        </div>
                        {!vaultReady && (
                            <Text type="tertiary" size="small" className="cs-login-vault-hint">
                                {t('login.vaultUnavailable', null, '当前访问方式无法加密保存密码（需 HTTPS 或 localhost），本页不支持记住密码。')}
                            </Text>
                        )}
                        <Button htmlType="submit" theme="solid" type="primary" size="large" block loading={loading}>
                            {t('login.submit', null, '登录')}
                        </Button>
                    </Form>
                    <Text type="tertiary" className="cs-login-note">{t('login.authorizedOnly', null, '仅在明确授权的范围内开展安全测试')}</Text>
                </Card>
            </section>
        </main>
    );
}
