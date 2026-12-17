# TODO — dsh-browser-pilot

改进清单。勾选项已完成；未勾选项按优先级排列，欢迎提 PR。

## 安全

- [x] 添加 `LICENSE`（MIT）并在 `package.json` 声明 `license`
- [x] 声明 `engines.dsh` 版本范围
- [x] 统一 `.gitignore`
- [x] 运行时检测 `window.dshDesktop.browser` 桥接不存在时，在面板底部显示提示，说明当前为截图回退模式
- [x] README 补充安全说明：`/api/browser-pilot/*` 对已认证 Peer 开放，`/input` 与 `/native/result` 可驱动浏览器

## 健壮性

- [x] 移除 `index.js` 中 `humanInput` 在 native 模式下的死代码；`/input` 在 native 模式下返回 409
- [ ] 截图回退模式的 Chrome 指纹处理（当前只关了 `AutomationControlled`）

## 工程质量

- [ ] 包名从 `@local/dsh-browser-pilot` 改为 `@xiangyaoan/dsh-browser-pilot`，同步 `cordis.patch.yml`（会改变插件身份，需重新安装并更新 profile 链接，建议在发布到 npm/插件市场前统一处理）
- [ ] `native-bridge.js` 单元测试（命令队列、超时、客户端替换）
- [x] GitHub Actions：`node --check` + `normalizeAddress` 测试（`.github/workflows/ci.yml`，需 token 带 `workflow` scope 才能推送）
- [x] README 安装步骤改为 `git clone` 后 Add plugin

## 功能

- [ ] 跟随弹窗/新标签页（当前被 DSH Desktop guest 策略拦截）
- [ ] 下载处理
- [ ] 多标签页支持
