# 兼容与依赖检查

## 依赖声明约定

与 DSH 对 out-of-tree 插件的要求一致：

- 运行时需要与宿主共享实例的包 → `peerDependencies` + `devDependencies`；按下文的导出分类判断。
- 仅测试使用的运行时包 → 只放 `devDependencies`，不为了统一格式新增 peer。
- 第三方库与无状态工具包（如 schemastery）→ `dependencies`；生产 import 必须由本 bundle 自己声明，根依赖与 dev-only 声明不能兜底。

## Host 运行时导出分类

对所有包，`pnpm lint` 离线读取本包 `dsh.reference.tag` 对应的[策略快照](<../scripts/dsh-policies/>)，核对 tag 和 commit。`@deepseek-ai/schemastery` 在语义检查器中单独豁免为可独立安装的依赖。

上游 `scripts/package-dependency-policy.ts` 提供三类数据。

| 字段 | 判定 |
|---|---|
| `duplicateSafePackages` | 整包允许独立安装，包括子路径 |
| `safeHostDependencyExports` | 指定导出可独立安装，放入 `dependencies` |
| `peerRequiredHostExports` | 指定导出要求共享实例，放入 `peerDependencies` 和 `devDependencies` |

[检查器](<../scripts/host-imports.mjs>)按完整模块路径和原始导出名检查 `@deepseek-ai/` 生产引用。别名和具名转导出保留原名，默认导入记为 `default`，命名空间、星号转导出、动态导入及 Node require 记为 `*`，仅副作用导入记为 `(side effect)`。同一包跨文件混用时，共享实例要求优先。未分类的导出仍会报错。

Cordis 单独按共享实例处理。上游未覆盖的外部 bundle 用法经人工复核后可在 `localPeers` 补充精确的共享导出。上游已有分类始终优先。测试依赖、宿主契约和安装检查继续按本仓库规则处理。

没有生产引用的 peer 仍须属于共享实例包。除 Cordis 外，须有上游或本地策略要求共享的导出。宿主注入的例外须在 [`unusedPeerContracts`](<../scripts/dependency-policy.mjs>) 按 bundle 和包名记录原因。例外只豁免使用量检查，移除 peer 或新增生产引用后须删除例外。

`@deepseek-ai/` 下的生产引用必须落入上游策略或 `localPeers`；普通第三方库和策略判定为可独立安装的导出放入 `dependencies`。仅测试使用的 `@deepseek-ai/dsh-*` 只需在 `devDependencies` 声明，其上游存在性与版本由 `pnpm check:dsh` 核对。`localPeers` 对所有包生效，上游升级时需复核。

### 浏览器平台模块

快照中的 `platformModules` 取自上游 `packages/client/web/src/platform.ts` 的 `PLATFORM_MODULES`。浏览器 loader 按本包基线检查，不使用 Host 导出分类。详见[浏览器约束](<client-bundle-constraints.md>)。

### 同步策略

新增或调整根基线或任一包的实现基准时，运行 `pnpm sync:dsh-policy`，随变更提交生成的 JSON。命令从本地 DSH Git 对象静态提取策略，不执行上游代码。可用 `--dsh-repo` 指定 checkout。不要手改快照。

运行 `pnpm check:dsh` 比对根基线和各包快照与上游数据，使用 `--target` 或 `--tag` 时按目标源码评估现有声明。临时评估未记录的 tag 无需保存快照。用法见[上游核对流程](<bundle-maintenance.md#对照本地-dsh-源码>)。

## 版本声明与语义关系

每个 bundle 的 manifest 是版本、`engines.dsh`、peer/dev 声明的唯一来源。宿主加载范围由 `engines.dsh` 声明，不用 `@deepseek-ai/dsh` peer 代替。[开发基线](<bundle-maintenance.md#开发基线>)只提供新包默认值。所有包的 `@deepseek-ai/dsh-*` 开发依赖必须精确匹配本包 `maintenance.yaml` 的 `dsh.reference.tag` 版本。Cordis、Schemastery 等独立版本线按各自声明核对。

共享 workspace 和锁文件不要求各 bundle 使用相同的生产或开发依赖版本，也不要求它们的 peer 范围相交。各 bundle 独立发布；能否在同一宿主上共存，需要结合各自的兼容声明和运行时验证判断。

`engines.dsh` 必须存在且为非空合法 SemVer 范围；共享实例包的 dev 必须为精确 SemVer，peer 必须为非空合法范围。每个 bundle 的 dev 必须满足自身的 peer，使用 `semver.satisfies(dev, peer, { includePrerelease: true })`，与 DSH 的 prerelease 判定一致。engines 与 peer 各自声明范围，不要求下界相同，非 DSH 包也按自己的版本线验证。

范围的语法合法性不等于合理性。检查器允许 `*` 和跨 minor 版本的合法声明，不自动限制上界；范围是否过宽、收紧或放宽的影响由 manifest diff/review 判断。使用 prerelease 时尤其需要复核上界：例如 `<2.0.0-0` 同时排除 `2.0.0-rc.1` 和稳定版，而 `<2.0.0` 在 `includePrerelease: true` 下允许该 rc。

合法声明与测试通过不是未来版本的运行时兼容保证；行为测试使用各 manifest 中的精确开发依赖，不代表已逐版或实机验证整个兼容范围。

## 工具分工

统一入口为根 `pnpm lint`，只读、不自动修复：

1. [ESLint 配置](<../eslint.config.mjs>)：按每个 bundle 自己的 manifest 配置现成 `no-extraneous-dependencies`；适配局部 `require` 遮蔽，并复用语义检查器的测试位置分类。补充声明检查，防止现成规则因包尚未安装/无法解析而漏报，禁止根依赖或生产 dev-only 兜底。
2. [语义检查器](<../scripts/check-dependencies.mjs>)：有效 engines 范围、显式共享实例分类、peer/dev 配对、精确 dev 与满足关系、unused peer/宿主契约例外、发现保护及禁止 `@deepseek-ai/dsh` peer。使用 ESLint 的 AST/scopes 收集源码 import，不自行解析 JavaScript。浏览器注册与平台 loader 另见 [client 约束](<client-bundle-constraints.md>)。
3. [文档检查器](<../scripts/check-documentation.mjs>) 读取维护记录，核对所有包的 DSH 开发依赖与实现基准是否一致。
4. [独立安装检查](<../scripts/check-bundles.mjs>)：核对 manifest 与实际目录、测试入口及默认可发现的 JS 测试文件、README、patch 路径与 YAML 序列、声明的 exports 及 patch 内可静态识别的本包插件名。检查生产源码中相对引用的目标存在且不越出包目录；声明 `files` 时，必要文件需被正向列表覆盖。

新增 bundle 被 [workspace globs](<../pnpm-workspace.yaml>) 自动纳入；新增或移动 bundle 目录时检查其覆盖情况；独立扫描发现未被 workspace 覆盖的 bundle 时失败。根 [工具 manifest](<../package.json>) 不含 `dsh.bundle`，所以市场不会把根当作 bundle，也不会优先选择根而遮蔽子目录；[CLI 测试](<../scripts/dependencies.test.mjs>) 验证这一保护。

## 源码检查边界

- 检查 bundle 下全部 `.js` / `.mjs` / `.cjs`，包括裸 import、跨行 import、named/star re-export、字面量动态 `import('pkg/subpath')`，以及未被局部绑定遮蔽的 `require('pkg')`。scoped/unscoped 子路径归一化到包名；Node builtins、相对路径、URL、`#imports` 和包自引用不视为外部 npm 依赖。测试文件不参与宿主导出分类，其语法由 ESLint 检查。
- 仅 bundle 根 `test/`、`tests/`、`__tests__/`（含其中子目录）、根 `*.test.js/mjs/cjs` 和根 `verify.mjs` 可使用 devDependencies。其它位置（包括 `src/tests/`、`src/__tests__/`、`src/*.test.*` 与非测试名自检脚本）按生产源码处理。现成 ESLint 规则、声明补洞与语义 import collector 共用 `isTestFile` 分类，不各自维护 glob。生产源码不能相对引用测试位置。维护中的包须提供[实测入口](<bundle-verification.md#编写场景>) `verify.mjs`，无需加入发布 `files`。peer 使用量只计生产 import；仅测试的宿主模块保持 dev-only。
- 浏览器 `factory(require)` 的局部 loader 不是 Node require。现有 client 中的 React 由宿主 ModuleLoader 提供，不因此追加 npm runtime peer。
- 非字面量动态加载、`createRequire`/`require.resolve` 的别名或包装、模板字面量、YAML 内嵌 JavaScript、客户端 loader/服务名注入不做依赖推导；修改这些加载路径时需人工核查。不分析 TypeScript/JSX。

## 独立安装仍需人工核对

- 只支持本仓库使用的直接导出和单星号映射，patch 检查不执行 `!!js`、不模拟宿主装配。涉及动态加载、资源路径、外部插件或其他包的子路径时，核对实际解析与宿主服务。
- `files` 检查按文件、目录与 glob 白名单核对，不求值 ignore 规则、生成步骤或最终安装产物。变更分发方式时验证真实安装；市场 Git 子目录与 npm tarball 不是同一种产物。测试文件可发现不代表行为覆盖充分。

## 验证

完整验证见 [AGENTS.md](<../AGENTS.md>)。`pnpm test:lint` 用临时仓库验证检查器的公开行为。市场 PR job 读取远端 refs，不能代替本地工作树检查；版本与发布测试边界见[发布说明](<plugin-market-publishing.md>)。

## 核对记录

- `dsh-v0.4.0-rc.1` @ `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`：`engines.dsh` 优先级与导出判定规则未变，`localPeers` 补充项仍适用。上游新增可独立安装的 `@deepseek-ai/dsh-util-text-detection` 和 `@deepseek-ai/dsh-util-text-secrets`，移除 `@deepseek-ai/dsh-ptc-runtime-node/configuration` 的 `resolvePersistentExecution` 共享分类；移除不代表允许独立安装。
- `dsh-v0.4.0-alpha.1` @ `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`：核对 `packages/boot/app-boot/src/plugin-compatibility.ts`。宿主有 `engines.dsh` 时只按该范围判断，缺失时才回退到 DSH peers。上游 `scripts/package-dependency-policy.ts` 对部分导出单独分类，本仓库按各包基准同步并核对该分类；导出名归一化（别名、默认导入、namespace/星号/动态导入/require、副作用导入）与未分类报错语义对照 `scripts/verify-package-dependencies.ts` 核对。
