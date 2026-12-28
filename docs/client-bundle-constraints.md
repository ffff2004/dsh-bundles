# 浏览器 client bundle 的约束

本仓库里带 browser half 的 bundle（`client.js` + `package.json` 的 `dsh.client`）由宿主拼进同一张启动图：同一 combo 的源文件**首尾直接拼接**，没有 IIFE、函数包装或模块作用域；其它来源的 client bundle 也可能同批，具体分组由宿主切分决定，**不可预期**。一个文件顶层声明就会进入共享作用域；同名 `let` / `const` / `class` 会让整批脚本直接 `SyntaxError`，Host 日志也可能没有对应记录。

上述拼接行为适用于默认主执行环境（Main Realm）。实验性脚本隔离会将入口排除在该批次之外，iframe 中的 `window` 和 `document` 指向隔离页面。依赖主页 DOM 的功能需单独验证。

两个文件各写一个 `const NS`，拼起来就是 `Uncaught SyntaxError: Identifier 'NS' has already been declared`。

## `pnpm lint` 自动检查

[依赖检查 CLI](<../scripts/check-dependencies.mjs>) 检查 manifest，ESLint 检查 bundle 根 `client.js` 的语法树与作用域；两者共用[浏览器策略](<../scripts/client-policy.mjs>)。

1. **文件和声明成套出现。** 根 `client.js`、`exports["./client"]: "./client.js"`、`dsh.client.platform: "web"` 缺一不可；纯 Host bundle 三者都不需要。
2. **共享顶层只放一次注册或一个立即执行函数（IIFE）。** 可直接写 `window.__ModuleLoader__.load({ id: '完整包名', factory(require) { … } })`；若有共享常量或辅助函数，把它们和注册一起放进 `;(function () { … })()`。允许空语句；IIFE 同步、无参，注册直接写在函数体内，不放进条件分支或回调。
3. **注册可静态核对。** `load` 只接收一个对象字面量，不用展开、计算键或访问器。`id` 是等于包名的字符串字面量，`factory` 是内联同步函数，签名为 `factory()` 或 `factory(require)`；两项都只写一次。
4. **只直接调用 factory 的平台 loader。** `require` 只接收一个字符串字面量，不接受变量、模板、别名或转交给其他函数。所有包均可使用自身 `maintenance.yaml` 的 `dsh.reference` 对应的全部 `PLATFORM_MODULES`，按[策略快照](<dependency-policy.md#同步策略>)精确匹配模块名，不需要声明 npm 依赖。禁止 `import`（含动态加载与 `import.meta`）、`export` 和 CommonJS 全局 `module`、`exports`、`require`。

## 人工核对

- 使用新模块时，核实其接口和运行时可用性。基线快照只验证模块名，不能保证 `engines.dsh` 范围内所有版本都提供相同接口。模块不在宿主表里会报 `client-modules: require("…") missed the module table`。
- 静态检查不执行脚本，不证明控制流一定能完成注册，也不追踪反射或运行时构造的访问。用行为测试和目标宿主确认注册及激活，核对 factory 返回的 `{ inject, apply }` 和实际注入需求。
- 样式随组件渲染 `<style>`，或用 `ctx.effect` 注入并清理；插槽用 `ctx.slots.inject` 注册，不要直接读别的插件的 DOM/样式。

## 症状

| 环节 | 表现 |
|---|---|
| 脚本加载 | 批量脚本加载失败或执行后仍未注册的入口，会改用各自的单资源 combo URL 重新加载。回退成功时功能可能正常，只有控制台留下 `SyntaxError` |
| 页面 | 只有可选入口激活失败时，控制台警告后继续启动。必需入口失败时抛错。验收时检查控制台和实际功能入口 |
| Host 日志 | 可能缺少对应记录。解析阶段的 SyntaxError 不经过 `importError` 记录路径 |
| 浏览器 DevTools | `SyntaxError: Identifier 'X' has already been declared`；`source:` 后就是 combo URL，可直接看出同批 bundle |

## 实现依据

升级 DSH 时按文件与符号复核，不记录行号；需要定位时直接 `rg` 符号名。

- 启动图排序与注册队列：`packages/client/modules/src/boot-graph.ts` 的 `orderByModuleGraph`、`bootInjections`
- 拼接与切分：`packages/client/modules/src/index.ts` 的 `buildComboScript`、`prepareSource`、`partitionComboRecords`
- 平台模块表：`packages/client/web/src/platform.ts` 的 `PLATFORM_MODULES`
- 注册与行校验：`packages/client/modules/src/client/manifest.ts` 的 `ClientBundleRegistration`；`packages/client/modules/src/index.ts` 的 `resolveMeta`
- 模块表错误与 `importError`：`packages/client/modules/src/client/system.ts` 的 `missed the module table`、`recordingImportError`、`importError`
- 页面报错：`packages/client/web/src/boot-client.ts` 的 `assertEntriesActive`
- 上游说明：DSH 源码 `packages/client/AGENTS.md` 的 “Shared modules and the module graph”

## 核对记录

按新到旧记录实现依据所对应的 DSH 源码版本，不代表 bundle 的兼容范围；兼容范围见各 bundle 的 manifest/README。

- `dsh-v0.4.0-rc.1` @ `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`：启动图排序和注册队列移至 `boot-graph.ts`，默认拼接与切分、隔离、平台模块表、注册及入口激活失败路径未变。仅核对源码，未实机复测。
- `dsh-v0.4.0-alpha.1` @ `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`：按源码核对默认拼接、脚本隔离、平台模块表和入口激活失败路径，未实机复测。
- `dsh-v0.2.2-rc.5` @ `9c2670d3bce5275e0d1610272958121af87787bb`：按源码核对拼接、切分、平台模块表、注册与错误路径；未逐项实机复测。
- `dsh-v0.2.1-rc.3` @ `1f81c047fc48fa190a683e469daa699857e9afe8`：初版记录为实测运行版本。
