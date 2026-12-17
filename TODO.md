# TODO — dsh-browser-pilot

改进清单。勾选项已完成；未勾选项按优先级排列，欢迎提 PR。

## 发版流程

- **每次发布前递增 `package.json` 的 `version`。** DSH 插件管理器用版本号判断"这是一个包的更新"；版本不变时，用 git URL 重新 `install_bundle` 会返回 `ambiguous-install`，且不会自动重载运行中的插件（需要手动「禁用 → 启用」）。
- 递增规则按语义化版本：只修 bug 用 patch，加功能用 minor，破坏性变更用 major。
- 同步更新 `CHANGELOG.md`，并打 git tag（`v1.1.0` 形式），方便回溯。

## 安全

- [x] 添加 `LICENSE`（MIT）并在 `package.json` 声明 `license`
- [x] 声明 `engines.dsh` 版本范围
- [x] 统一 `.gitignore`
- [x] 运行时检测 `window.dshDesktop.browser` 桥接不存在时，在面板底部显示提示，说明当前为截图回退模式
- [x] README 补充安全说明：`/api/browser-pilot/*` 对已认证 Peer 开放，`/input` 与 `/native/result` 可驱动浏览器

## 健壮性

- [x] 移除 `index.js` 中 `humanInput` 在 native 模式下的死代码；`/input` 在 native 模式下返回 409
- [x] 用户手动在面板地址栏打开（或页内点击导航）的页面，agent 也能控制：webview 改为面板可见即挂载，`active` 由真实页面状态决定而非 agent 是否调过 `open`；`status` 不再对已有页面误报"未激活"
- [x] 慢页面 `open` 不再误判失败：`loadURL` 等到真正的 did-finish-load/did-fail-load，不再 2.5s 竞速放弃；超时后晚到的结果仍被吸收以同步页面状态
- [x] webview 只在面板生命周期内挂载一次：此前按 `active` 重建导致 `open` 导航旧实例、`snapshot` 读到新空白实例
- [ ] 截图回退模式的 Chrome 指纹处理（当前只关了 `AutomationControlled`）

## 工程质量

- [x] 包名从 `@local/dsh-browser-pilot` 改为 `@xiangyaoan/dsh-browser-pilot`，同步 `cordis.patch.yml`，profile 链接与 bundle 列表已更新
- [ ] `native-bridge.js` 单元测试（命令队列、超时、客户端替换）
- [x] GitHub Actions：`node --check` + `normalizeAddress` 测试（`.github/workflows/ci.yml`，需 token 带 `workflow` scope 才能推送）
- [x] README 安装步骤改为 `git clone` 后 Add plugin

## 功能

- [ ] 跟随弹窗/新标签页（当前被 DSH Desktop guest 策略拦截）
- [ ] 下载处理
- [ ] 多标签页支持
