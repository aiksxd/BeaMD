# Contributing to BeaMD

- 保持**零运行时依赖**与**原生 ESM / 无构建**：不要在 `src/` 顶层 import 第三方库或引入 bundler 语法；渲染器经 `options.renderers` 注入。
- 遵循块级混合架构：纯数据变更走 `core/transaction.js` / `core/table-ops.js`，交互状态放 `dom/editor.js` 或 `features/`，不要绕开事务直接改 Markdown 字符串。
- 可调参数/规则优先抽成数据表（参考 `core/registry.js`、`features/math-symbols.js`），避免散落魔数。
- 提交前运行：

```bash
npm test
npm run test:e2e
```

- 新增交互请补充对应测试；DOM 测试沿用无头 Chromium 点击/键盘事件，不依赖测试框架。
- 图标只使用开源可商用且许可兼容的来源，并在 `THIRD_PARTY_NOTICES.md` 中补登。