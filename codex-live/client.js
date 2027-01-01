/**
 * Codex quota, browser half: a settings page and conversation control for the account the
 * `codex-live` provider runs on.
 *
 * The Host owns every conversation with the ChatGPT backend and the
 * `~/.codex/auth.json` credential. The settings page and control share quota
 * reads. Only the local, session-scoped guard state is polled; polling must
 * never trigger an upstream usage request. Reset-credit redemption uses the
 * platform Modal and an idempotency key minted when the dialog opens.
 *
 * Formatting helpers are plain functions without React or DOM so `client.test.mjs`
 * can exercise the calendar and percentage rules directly through `__test`.
 */

;(function () {
  /** Locale namespace of this plugin's copy. */
  const NS = 'codexQuota'

  /**
   * Document-relative copies of the Host routes. They must stay in step with
   * `QUOTA_PATH` / `CONSUME_PATH` in `index.js`: the two halves are separate
   * artifacts sharing no module, so a test pins the two spellings together.
   */
  const QUOTA_URL = 'api/codex-live/quota'
  const GUARD_URL = `${QUOTA_URL}/guard`
  const CONSUME_URL = 'api/codex-live/quota/consume'

  /**
   * The credential path this page names when the Host does not report one. The
   * Host sends `authPath` because `codexHome` is configurable: the default reads
   * `~/.codex/auth.json`, a custom one does not, and a wrong path is worse than
   * none in the one message meant to help someone fix their login.
   */
  const AUTH_PATH = '~/.codex/auth.json'

  /** The credential path a status should name, falling back to the default home. */
  function authPathOf(view) {
    return typeof view?.authPath === 'string' && view.authPath.length > 0 ? view.authPath : AUTH_PATH
  }

  /** Use the displayed percentage for both the input bar and settings. */
  function remainingColor(percent) {
    if (percent <= 15) return 'var(--dsw-alias-state-error-primary)'
    if (percent <= 30) return 'var(--dsw-alias-state-warn-primary)'
    return undefined
  }

  /** Credits expiring inside this horizon get warning-colored expiry text. */
  const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000

  /** Window-label thresholds: hours below two days, whole days from there on. */
  const HOUR_SECONDS = 60 * 60
  const DAY_SECONDS = 48 * HOUR_SECONDS
  const SECONDS_PER_DAY = 24 * HOUR_SECONDS

  /** English month abbreviations for the cross-day form; fixed so formatting cannot drift with ICU data. */
  const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

  // PartialArguments is not a browser platform module. Chat and the generic tool
  // row need only a sealed argument view; the expanded body reads argsRaw.
  function searchArguments(fields) {
    const text = key => typeof fields[key] === 'string' ? fields[key] : undefined
    return {
      isSealed: true, closed: () => true,
      has: key => Object.hasOwn(fields, key), complete: key => Object.hasOwn(fields, key),
      value: key => fields[key], text,
      textPrefix: (key, limit) => text(key)?.slice(0, limit),
      stringExceeds: (key, limit) => text(key)?.length > limit,
    }
  }

  // Render as native tool output, not executable markup. Only strip provider
  // metadata from the display copy; published/crawled dates belong to the reader.
  function searchResultText(result) {
    const title = typeof result?.title === 'string' ? result.title.trim() : ''
    const url = typeof result?.url === 'string' ? result.url : ''
    const snippet = typeof result?.snippet === 'string' ? result.snippet
      .replace(/\uE200cite(?:\uE202[^\uE200-\uE202\r\n]+)+\uE201[ \t]*/gu, '')
      .replace(/^\s*\[wordlim:\s*\d+\][ \t]*/iu, '').trim() : ''
    return [title, url, snippet].filter(Boolean).join('\n')
  }

  function searchBlock(start, event, t) {
    const { action, status, turn, step, callId, queries, url, pattern, sources } = event.data
    const name = t({ search: 'searchCall', open_page: 'openPage', find_in_page: 'findInPage' }[action])
    const description = queries?.join(' · ') || [pattern, url].filter(Boolean).join(' · ')
    const fields = { ...queries && { queries }, ...pattern && { pattern }, ...url && { url } }
    const argsRaw = JSON.stringify(fields)
    const args = searchArguments({ description, ...fields })
    const common = { name, callId, args, subCalls: [] }
    const { location } = start
    const end = location.kind === 'step' && location.step.status === 'closed'
      ? location.step.end : location.turn?.status === 'closed' ? location.turn.end : undefined
    if (status === 'running' && !end) {
      return { ...common, phase: 'start', turn, step, argsRaw, time: start.event.time }
    }
    const { seq, time } = status === 'running' ? end : event
    const output = Array.isArray(event.data.results) ? event.data.results.map(searchResultText).filter(Boolean) : []
    const lines = output.length ? [output.join('\n\n')]
      : (sources ?? []).map(source => [source.title, source.url].filter(Boolean).join(' — '))
    if (status === 'failed') lines.unshift(t('actionFailed'))
    return {
      ...common, kind: 'tool-result', seq, time, call: { name, argsRaw }, callTime: start.event.time,
      content: lines.length ? [{ type: 'text', text: lines.join('\n') }] : [],
      isError: status !== 'completed',
      ...status === 'cancelled' || status === 'running' ? { error: { name: 'Interrupted', code: 'interrupted' } } : {},
    }
  }

  // Restored plugin records are untyped and can outlive their writer.
  function matchSearch({ ignorable, data }) {
    if (!ignorable || typeof data?.callId !== 'string' || !data.callId
      || !['search', 'open_page', 'find_in_page'].includes(data.action)
      || !['running', 'completed', 'failed', 'cancelled'].includes(data.status)
      || [data.url, data.pattern].some(value => value !== undefined && typeof value !== 'string')
      || data.queries !== undefined && !(Array.isArray(data.queries) && data.queries.every(q => typeof q === 'string'))
      || data.sources !== undefined && !(Array.isArray(data.sources) && data.sources.every(source =>
        typeof source?.url === 'string' && (source.title === undefined || typeof source.title === 'string')))) return null
    return { id: `${data.turn}:${data.step}:${data.callId}`, role: 'start' }
  }

  function searchDefinition(t) {
    return {
      kind: 'codex-live/search', target: 'chat',
      // Each snapshot can open the card when earlier pages are not loaded.
      match: { 'plugin:codex-live/search': matchSearch },
      start: (_, match) => match.event,
      update: (_, match) => match.event,
      buildViewNode({ key, id, start, state }) {
        return {
          key, id, kind: 'tool-call', target: 'chat', visibility: 'visible',
          anchorSeq: start.event.seq, location: start.location,
          data: { root: searchBlock(start, state, t) },
        }
      },
    }
  }

  /** Simplified Chinese dictionary (the key-set source of truth). */
  const zh = {
    'searchCall': 'Codex 搜索',
    'openPage': 'Codex 打开网页',
    'findInPage': 'Codex 页内查找',
    'actionFailed': '操作失败',
    'search': 'Codex 云端搜索',
    'disabled': '关闭',
    'cached': '缓存搜索（不实时联网）',
    'live': '实时搜索（允许联网）',
    'settingsError': '未能保存设置，请重试。',
    'threshold': 'Codex 额度阈值（%，0 禁用）',
    'release': '额度不足，放行本轮及子会话请求',
    'nav': 'Codex 额度',
    'intro': '数据来自 Codex CLI 的登录凭据，只读展示',
    'refresh': '刷新',
    'updatedAt': '更新于 {time}',
    'windowFallback': '窗口',
    'hours': '{count} 小时',
    'days': '{count} 天',
    'minutes': '{count} 分钟',
    'resetIn': '{duration}后重置',
    'resetDue': '已到重置时间',
    'remainingPercent': '剩余 {percent}%',
    'resetAt': '{time} 重置',
    'dateTime': '{month} 月 {day} 日 {time}',
    'creditsToggle': '重置券（{count}）',
    'creditsUnavailable': '可用 {count} 张 · 详情读取失败',
    'creditsEmpty': '暂无重置券',
    'retry': '重试',
    'creditFallback': '重置券',
    'use': '使用',
    'neverExpires': '不过期',
    'nearestExpiry': '最近过期',
    'expiryAt': '{time} 过期',
    'expirySentence': '券于 {time} 过期。',
    'confirmTitle': '使用重置券？',
    'confirmBody': '将重置当前 {windows} 窗口的已用额度，且不可撤销。',
    'confirmBodyGeneric': '将重置当前额度，且不可撤销。',
    'windowWithRemaining': '{label}（剩余 {percent}%）',
    'listSeparator': '、',
    'confirmEarlier': '注意：还有更早过期的券（{time}），建议先用它。',
    'redeem': '使用',
    'redeeming': '使用中…',
    'cancel': '取消',
    'close': '关闭',
    'redeemFailed': '兑换失败，请重试',
    'outcomeReset': '已重置 {count} 个窗口',
    'outcomeResetNoCount': '已重置',
    'outcomeNothingToReset': '当前没有需要重置的用量，券未消耗',
    'outcomeNoCredit': '没有可用重置券',
    'outcomeAlreadyRedeemed': '这张券已生效或已被使用',
    'outcomeUnknown': '兑换已完成，请刷新查看结果',
    'noCredential': '未找到 Codex 登录凭据。',
    'tokenExpired': 'Codex 登录凭据已过期。',
    'credentialFile': '凭据文件：{path}',
    'runCodex': '运行一次 codex CLI 刷新登录。',
    'noPlan': '该账号没有额度窗口（API-key 登录）。',
    'upstreamError': '读取失败',
    'requestFailed': '读取失败，请重试',
    'loading': '读取中…',
  }

  /** English dictionary, key-identical to the Chinese source of truth. */
  const en = {
    'searchCall': 'Codex Search',
    'openPage': 'Codex Open Page',
    'findInPage': 'Codex Find in Page',
    'actionFailed': 'Action failed',
    'search': 'Codex cloud search',
    'disabled': 'Off',
    'cached': 'Cached search (no live access)',
    'live': 'Live search (web access allowed)',
    'settingsError': 'Could not save settings. Try again.',
    'threshold': 'Codex quota threshold (%, 0 disables)',
    'release': 'Low quota. Allow requests for this turn and its child sessions.',
    'nav': 'Codex quota',
    'intro': 'Data comes from the Codex CLI login credential and is read-only.',
    'refresh': 'Refresh',
    'updatedAt': 'Updated at {time}',
    'windowFallback': 'Window',
    'hours': '{count} h',
    'days': '{count} d',
    'minutes': '{count} min',
    'resetIn': 'resets in {duration}',
    'resetDue': 'Reset due',
    'remainingPercent': '{percent}% left',
    'resetAt': 'resets at {time}',
    'dateTime': '{month} {day}, {time}',
    'creditsToggle': 'Reset credits ({count})',
    'creditsUnavailable': '{count} available · could not load details',
    'creditsEmpty': 'No reset credits',
    'retry': 'Retry',
    'creditFallback': 'Reset credit',
    'use': 'Use',
    'neverExpires': 'Does not expire',
    'nearestExpiry': 'Expires soonest',
    'expiryAt': 'expires {time}',
    'expirySentence': 'The credit expires on {time}.',
    'confirmTitle': 'Use a reset credit?',
    'confirmBody': 'This resets the used usage of the current {windows} windows and cannot be undone.',
    'confirmBodyGeneric': 'This resets the current quota and cannot be undone.',
    'windowWithRemaining': '{label} ({percent}% left)',
    'listSeparator': ', ',
    'confirmEarlier': 'Note: a credit expiring earlier is still available ({time}); use it first.',
    'redeem': 'Use',
    'redeeming': 'Using…',
    'cancel': 'Cancel',
    'close': 'Close',
    'redeemFailed': 'Redemption failed. Try again.',
    'outcomeReset': 'Reset {count} windows',
    'outcomeResetNoCount': 'Reset',
    'outcomeNothingToReset': 'There was nothing to reset; the credit was not used',
    'outcomeNoCredit': 'No reset credit is available',
    'outcomeAlreadyRedeemed': 'This credit was already applied or used',
    'outcomeUnknown': 'Redemption finished; refresh to see the result',
    'noCredential': 'No Codex login credential was found.',
    'tokenExpired': 'The Codex login credential has expired.',
    'credentialFile': 'Credential file: {path}',
    'runCodex': 'Run the codex CLI once to refresh the login.',
    'noPlan': 'This account has no quota windows (API-key login).',
    'upstreamError': 'Could not read quota',
    'requestFailed': 'Could not read quota. Try again.',
    'loading': 'Loading…',
  }

  /**
   * Settings-page geometry, copied from the other sections: one 720px column,
   * a 16px/500 heading, 14px supporting copy, and a card per surface. Every
   * color is an alias token so the page follows the active theme; class names
   * carry the bundle prefix because this stylesheet is global, not a CSS module.
   */
  const STYLE = `
  .dsh-codex-quota-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 720px;
  }
  .dsh-codex-quota-title {
    margin: 0;
    font-size: 16px;
    font-weight: 500;
    line-height: 1.4;
    color: var(--dsw-alias-label-primary);
  }
  .dsh-codex-quota-intro {
    margin: 0;
    font-size: 14px;
    line-height: 1.5;
    color: var(--dsw-alias-label-secondary);
  }
  .dsh-codex-quota-card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 14px;
    background: var(--dsw-alias-settings-card-fill);
    border: 1px solid var(--dsw-alias-settings-card-stroke);
    border-radius: var(--dsw-radius-xl);
  }
  .dsh-codex-quota-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .dsh-codex-quota-identity {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .dsh-codex-quota-brand {
    font-size: 14px;
    font-weight: 600;
    color: var(--dsw-alias-label-primary);
  }
  .dsh-codex-quota-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    font-size: 13px;
    color: var(--dsw-alias-label-secondary);
  }
  .dsh-codex-quota-email {
    overflow-wrap: anywhere;
  }
  .dsh-codex-quota-dot {
    color: var(--dsw-alias-label-tertiary);
  }
  .dsh-codex-quota-refresh[aria-busy='true'] {
    opacity: 0.6;
  }
  .dsh-codex-quota-updated {
    font-size: 12px;
    color: var(--dsw-alias-label-tertiary);
    font-variant-numeric: tabular-nums;
  }
  /* One grid for every window row, so the tracks are shared: the label, the
     remaining text, and the reset instant each size to the widest cell across
     rows, and both progress bars land on exactly the same track. */
  .dsh-codex-quota-windows {
    display: grid;
    grid-template-columns: max-content max-content minmax(72px, 1fr) max-content;
    align-items: center;
    column-gap: 10px;
    row-gap: 10px;
  }
  /* The row wrapper is grouping only; its four cells are the grid items. */
  .dsh-codex-quota-window {
    display: contents;
  }
  .dsh-codex-quota-window-label {
    flex: none;
    min-width: 56px;
    font-size: 13px;
    color: var(--dsw-alias-label-primary);
  }
  .dsh-codex-quota-window-remaining {
    flex: none;
    min-width: 72px;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    color: var(--dsw-alias-label-secondary);
  }
  .dsh-codex-quota-progress {
    /* The flex shorthand only matters in the narrow-layout fallback below. */
    flex: 1 1 120px;
    min-width: 72px;
    height: 6px;
    overflow: hidden;
    background: var(--dsw-alias-interactive-bg-hover);
    border-radius: 999px;
  }
  .dsh-codex-quota-progress-fill {
    display: block;
    height: 100%;
    background: var(--dsw-alias-brand-primary);
    border-radius: inherit;
  }
  .dsh-codex-quota-reset {
    flex: none;
    justify-self: end;
    margin-left: auto;
    font-size: 12px;
    color: var(--dsw-alias-label-tertiary);
    font-variant-numeric: tabular-nums;
  }
  /* Below this width the shared tracks would squeeze the bar to nothing, so the
     rows go back to independent flex lines (and the date may wrap). */
  @media (max-width: 560px) {
    .dsh-codex-quota-windows {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dsh-codex-quota-window {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
  }
  .dsh-codex-quota-divider {
    height: 1px;
    background: var(--dsw-alias-settings-card-stroke);
  }
  .dsh-codex-quota-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 0;
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    color: var(--dsw-alias-label-primary);
    text-align: left;
    background: none;
    border: 0;
    cursor: pointer;
  }
  .dsh-codex-quota-toggle:focus-visible {
    outline: 2px solid var(--dsw-alias-brand-primary);
    outline-offset: 2px;
  }
  .dsh-codex-quota-chevron {
    display: inline-block;
    color: var(--dsw-alias-label-tertiary);
    transition: transform 120ms ease;
  }
  .dsh-codex-quota-toggle[aria-expanded='true'] .dsh-codex-quota-chevron {
    transform: rotate(90deg);
  }
  .dsh-codex-quota-credit-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .dsh-codex-quota-credit {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .dsh-codex-quota-credit-copy {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .dsh-codex-quota-credit-title {
    font-size: 13px;
    color: var(--dsw-alias-label-primary);
  }
  .dsh-codex-quota-credit-expiry {
    font-size: 12px;
    color: var(--dsw-alias-label-tertiary);
    font-variant-numeric: tabular-nums;
  }
  .dsh-codex-quota-credit-description {
    font-size: 12px;
    line-height: 1.4;
    color: var(--dsw-alias-label-secondary);
  }
  .dsh-codex-quota-credit-title[data-nearest='true'],
  .dsh-codex-quota-credit-expiry[data-nearest='true'] {
    font-weight: 600;
  }
  .dsh-codex-quota-warn {
    color: var(--dsw-alias-state-warn-primary);
  }
  .dsh-codex-quota-message {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--dsw-alias-label-secondary);
  }
  .dsh-codex-quota-detail {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    color: var(--dsw-alias-label-tertiary);
    overflow-wrap: anywhere;
  }
  .dsh-codex-quota-path {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    color: var(--dsw-alias-label-primary);
    overflow-wrap: anywhere;
  }
  .dsh-codex-quota-result {
    font-size: 13px;
    line-height: 1.5;
    color: var(--dsw-alias-state-success-primary);
  }
  .dsh-codex-quota-error {
    color: var(--dsw-alias-state-error-primary);
  }
  .dsh-codex-quota-confirm {
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--dsw-alias-label-secondary);
  }
  .dsh-codex-quota-confirm p {
    margin: 0;
  }
  .dsh-codex-quota-sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  `

  /** Replace `{name}` placeholders; missing parameters stay visible rather than turning into "undefined". */
  function translate(dict, key, params) {
    const template = dict[key] ?? key
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
  }

  /** Chinese fallback translator for the pure helpers' default arguments. */
  const tZh = (key, params) => translate(zh, key, params)

  /** English translator used by the tests and by date formatting in an English UI. */
  const tEn = (key, params) => translate(en, key, params)

  /** Zero-pad a clock component. */
  function pad2(value) {
    return String(value).padStart(2, '0')
  }

  /**
   * Label a rate-limit window only as hours or days: the page shows planning
   * horizons, not the backend's exact second count.
   * @param limitSeconds - upstream `limit_window_seconds`, absent on some plans.
   * @param t - translator for the active namespace.
   * @returns "5 小时", "7 天", or the generic "窗口" fallback.
   */
  function windowLabel(limitSeconds, t = tZh) {
    if (typeof limitSeconds !== 'number' || !Number.isFinite(limitSeconds) || limitSeconds <= 0) {
      return t('windowFallback')
    }
    if (limitSeconds < DAY_SECONDS) {
      return t('hours', { count: Math.max(1, Math.round(limitSeconds / HOUR_SECONDS)) })
    }
    return t('days', { count: Math.max(1, Math.round(limitSeconds / SECONDS_PER_DAY)) })
  }

  /** Whether a locale tag wants Chinese date punctuation; every other language falls through to English. */
  function dateLanguage(locale) {
    return typeof locale === 'string' && locale.toLowerCase().startsWith('zh') ? 'zh' : 'en'
  }

  /**
   * Format an instant the way the settings copy uses it: time-only on the
   * browser's current local day, with a date when the instant lies on another
   * day. The "重置"/"过期" suffix belongs to the surrounding sentence, so this
   * helper stays reusable by both labels.
   * @param at - instant in ms.
   * @param now - reference instant in ms.
   * @param t - translator carrying the date-time pattern.
   * @param locale - active locale tag, used only to choose numeric vs. month-name dates.
   * @returns "HH:mm" or "M 月 D 日 HH:mm" / "MMM D, HH:mm".
   */
  function formatInstant(at, now, t, locale) {
    const date = new Date(at)
    const current = new Date(now)
    const sameDay = date.getFullYear() === current.getFullYear()
      && date.getMonth() === current.getMonth()
      && date.getDate() === current.getDate()
    const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    if (sameDay) return time
    const chinese = dateLanguage(locale) === 'zh'
    return t('dateTime', {
      month: chinese ? String(date.getMonth() + 1) : EN_MONTHS[date.getMonth()],
      day: date.getDate(),
      time,
    })
  }

  /** `HH:mm:ss` for the "updated at" line. */
  function clockLabel(at) {
    const date = new Date(at)
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  }

  /** A usable expiry instant, or Infinity for "no date" / a malformed one (sorts last). */
  function expiryOf(item) {
    return typeof item?.expiresAt === 'number' && Number.isFinite(item.expiresAt)
      ? item.expiresAt
      : Number.POSITIVE_INFINITY
  }

  /**
   * Order credits by expiry (undated last) and project which ones deserve
   * emphasis. "Nearest" is the strictly earliest dated credit, the first one on a
   * tie; "expiring soon" is any credit at most seven days away, including an
   * already-expired one. Sorting is the only pass over the input; one walk over
   * the sorted copy then yields everything the renderer needs, so no caller
   * sorts, finds, and re-joins.
   * @param items - the `credits.items` array, in any order; anything else is empty.
   * @param now - current instant in ms.
   * @returns the sorted copy (the input is never mutated), the nearest credit
   *   (undefined when every credit is undated), and the warn-colored ids.
   */
  function decorateCredits(items, now = Date.now()) {
    if (!Array.isArray(items)) return { sorted: [], nearest: undefined, expiringSoonIds: [] }
    const sorted = [...items].sort((left, right) => expiryOf(left) - expiryOf(right))
    let nearest
    const expiringSoonIds = []
    for (const item of sorted) {
      const at = expiryOf(item)
      if (at === Number.POSITIVE_INFINITY) continue
      nearest ??= item
      if (at - now <= EXPIRING_SOON_MS) expiringSoonIds.push(item.id)
    }
    return { sorted, nearest, expiringSoonIds }
  }

  /**
   * The request body for one confirmation. The credit's own id is the only
   * source: a confirmation that stored the credit but not its id used to post
   * `creditId: undefined`, which JSON drops and the Host rejects with a 400.
   * @param state - the open confirmation (`{ redeemRequestId, credit }`).
   * @returns the exact body `/api/codex-live/quota/consume` validates.
   */
  function consumePayload(state) {
    return { redeemRequestId: state.redeemRequestId, creditId: state.credit.id }
  }

  /**
   * The remaining percentage as an integer, so the text and the fill width
   * describe the same number. A missing/malformed value means "nothing used".
   * @param window - one quota window.
   * @returns 0..100, rounded.
   */
  function remainingPercentOf(window) {
    const value = typeof window?.remainingPercent === 'number' && Number.isFinite(window.remainingPercent)
      ? window.remainingPercent
      : 100
    return Math.min(100, Math.max(0, Math.round(value)))
  }

  /**
   * The copy for one redemption outcome.
   * @param outcome - one of the Host's four outcomes.
   * @param windowsReset - how many windows the Host reported reset.
   * @param t - translator.
   * @returns a non-empty sentence.
   */
  function outcomeText(outcome, windowsReset, t = tZh) {
    if (outcome === 'reset') {
      return typeof windowsReset === 'number' && Number.isFinite(windowsReset)
        ? t('outcomeReset', { count: windowsReset })
        : t('outcomeResetNoCount')
    }
    if (outcome === 'nothing-to-reset') return t('outcomeNothingToReset')
    if (outcome === 'no-credit') return t('outcomeNoCredit')
    if (outcome === 'already-redeemed') return t('outcomeAlreadyRedeemed')
    return t('outcomeUnknown')
  }

  /**
   * The window clause of the confirmation sentence.
   * @param windows - the snapshot's windows.
   * @param t - translator.
   * @returns comma-separated "5 小时（剩余 95%）" pieces, or an empty string.
   */
  function windowSummary(windows, t) {
    return windows.map(window => t('windowWithRemaining', {
      label: windowLabel(window.limitSeconds, t),
      percent: remainingPercentOf(window),
    })).join(t('listSeparator'))
  }

  /** Combine a base class with the low/warn modifier without a classnames dependency. */
  function withWarn(className, warn) {
    return warn ? `${className} dsh-codex-quota-warn` : className
  }

  const BAR_STYLE = `
    .dsh-codex-bar { display:inline-flex; align-items:center; gap:3px; white-space:nowrap;
      font-size:12px; color:var(--dsw-alias-label-tertiary); font-variant-numeric:tabular-nums }
    .dsh-codex-bar button { display:inline-block; border:none; background:none;
      padding:3px; font:inherit; color:inherit; cursor:pointer; white-space:pre }
    .dsh-codex-bar svg { display:block }
    .dsh-codex-bar button:hover { color:var(--dsw-alias-label-primary) }
    @media (prefers-reduced-motion:no-preference) {
      .dsh-codex-bar button:disabled svg { animation:dsh-codex-spin 1s linear infinite }
    }
    @keyframes dsh-codex-spin { to { transform:rotate(360deg) } }
  `

  function compact(unit, args) {
    return args ? `${args.count}${unit === 'hours' ? 'h' : 'd'}` : '?'
  }

  function countdown(at, t) {
    const minutes = Math.max(0, Math.ceil((at - Date.now()) / 60000))
    const hours = Math.floor(minutes / 60)
    const parts = hours >= 24
      ? [['days', Math.floor(hours / 24)], ['hours', hours % 24]]
      : [['hours', hours], ['minutes', minutes % 60]]
    const duration = parts.filter(([, n]) => n).map(([unit, count]) => t(unit, { count })).join(' ')
    return duration ? t('resetIn', { duration }) : t('resetDue')
  }

  window.__ModuleLoader__.load({
    id: '@ffff2004-dsh-packages/codex-live',
    factory(require) {
      const React = require('react')
      const { Modal, Button } = require('@deepseek-ai/dsh-client-ui-primitives')
      const h = React.createElement

      function PluginSettings({ t, store }) {
        const state = React.useSyncExternalStore(store.subscribe, store.snapshot)
        const [status, setStatus] = React.useState('idle')
        if (state.status !== 'ready') return null
        const disabled = !state.writable || status === 'saving'
        const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }
        const style = { font: 'inherit', color: 'inherit', background: 'transparent', padding: '6px 10px', borderRadius: 8 }
        async function save(key, value) {
          if (disabled || value === state.value[key]) return
          setStatus('saving')
          try {
            setStatus(await store.save(key, value, state.revision) ? 'idle' : 'error')
          } catch {
            setStatus('error')
          }
        }
        const threshold = state.value.quotaThreshold ?? 10
        return h('div', { style: { display: 'grid', gap: 12 } },
          h('label', { style: row }, t('search'),
            h('select', { value: state.value.webSearch, disabled, style,
              onChange: event => save('webSearch', event.target.value) },
            ...['disabled', 'cached', 'live'].map(value => h('option', { key: value, value }, t(value)))),
          ),
          h('label', { style: row }, t('threshold'),
            h('input', { type: 'number', min: 0, max: 100, step: 1, required: true, disabled, style,
              key: threshold, defaultValue: threshold,
              onKeyDown: event => { if (event.key === 'Enter') event.currentTarget.blur() },
              onBlur: ({ currentTarget: input }) => {
                const value = input.valueAsNumber
                input.value = String(threshold)
                if (Number.isInteger(value) && value >= 0 && value <= 100) return save('quotaThreshold', value)
              },
            }),
          ),
          status === 'error' && h('p', { role: 'alert' }, t('settingsError')),
        )
      }

      // One snapshot per plugin activation. Closing settings must not cancel a bar refresh.
      function quotaStore() {
        const listeners = new Set()
        let state = { busy: true, now: Date.now() }
        let pending
        function publish(next) {
          state = next
          for (const notify of listeners) notify()
        }
        async function read(refresh = false) {
          pending?.abort()
          const controller = new AbortController()
          pending = controller
          publish({ ...state, busy: true })
          try {
            const response = await fetch(`${QUOTA_URL}${refresh ? '?refresh=1' : ''}`, {
              cache: 'no-store', signal: controller.signal, headers: { accept: 'application/json' },
            })
            const view = response.ok ? await response.json() : undefined
            if (pending !== controller) return
            if (typeof view?.status !== 'string') {
              publish({ busy: false, requestFailed: true, denied: [401, 403].includes(response.status) })
            } else {
              publish({ busy: false, view, now: Date.now() })
            }
          } catch {
            if (pending === controller) publish({ busy: false, requestFailed: true })
          } finally {
            if (pending === controller) pending = undefined
          }
        }
        return {
          subscribe(listener) {
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
              if (!listeners.size) {
                pending?.abort()
                pending = undefined
                state = { busy: true, now: Date.now() }
              }
            }
          },
          snapshot: () => state,
          load: () => { if (!pending) void read() },
          refresh: () => { void read(true) },
          afterRedemption: () => { void read() },
        }
      }

      function useQuota(store) {
        const state = React.useSyncExternalStore(store.subscribe, store.snapshot)
        React.useEffect(store.load, [store])
        return state
      }

      // The selected provider need not be the provider of a blocked child.
      function useGuard(sessionId) {
        const [guard, setGuard] = React.useState()
        React.useEffect(() => {
          setGuard(undefined)
          if (!sessionId) return
          let pending
          let releasing = false
          async function update(ticket) {
            if (releasing || (!ticket && (pending || globalThis.document?.hidden))) return
            if (ticket) {
              releasing = true
              pending?.abort() // An older poll must not overwrite the POST result.
            }
            const controller = new AbortController()
            pending = controller
            try {
              const response = await fetch(ticket ? GUARD_URL : `${GUARD_URL}?sessionId=${encodeURIComponent(sessionId)}`, {
                signal: controller.signal, cache: 'no-store',
                ...(ticket && { method: 'POST', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ sessionId, ticket }) }),
              })
              const state = response.ok ? await response.json() : undefined
              if (controller.signal.aborted) return
              setGuard(state?.blocked === true && typeof state.ticket === 'string' && state.ticket
                ? { sessionId, release: () => update(state.ticket) } : undefined)
            } catch {
              // The next poll will reconcile a lost response.
              if (!controller.signal.aborted) setGuard(undefined)
            } finally {
              if (pending === controller) {
                pending = undefined
                releasing = false
              }
            }
          }
          void update()
          const timer = setInterval(() => { void update() }, 2000)
          return () => {
            clearInterval(timer)
            pending?.abort()
          }
        }, [sessionId])
        return guard?.sessionId === sessionId ? guard?.release : undefined
      }

      function QuotaControl({ directory, getRoute, sessionId, ...props }) {
        const release = useGuard(sessionId)
        const provider = React.useSyncExternalStore(
          React.useCallback(listener => directory.subscribe(listener), [directory]),
          () => directory.getSnapshot().current?.provider,
        )
        const [route, setRoute] = React.useState()
        React.useEffect(() => {
          if (!provider || route) return
          let active = true
          void getRoute().then(value => { if (active) setRoute(value) })
          return () => { active = false }
        }, [provider, route, getRoute])
        return release || (route && route === provider) ? h(QuotaBar, { ...props, release }) : null
      }

      function QuotaBar({ store, source, t, open, release }) {
        const { view, busy, denied, requestFailed } = useQuota(store)
        React.useEffect(() => source?.subscribe(() => {
          const { change } = source.getSnapshot()
          if (change.kind === 'append' && change.entries.some(({ event }) =>
            event.type === 'turn/end' && event.data.reason.kind === 'completed')) store.load()
        }), [source, store])
        if (denied) return null
        const windows = view?.status === 'ok' ? view.windows : []
        const message = { 'no-credential': 'noCredential', 'token-expired': 'tokenExpired',
          'no-plan': 'noPlan', 'upstream-error': 'upstreamError' }[view?.status]
        const tooltip = () => windows.length ? windows.map(win => {
          const label = windowLabel(win.limitSeconds, compact)
          const remaining = t('remainingPercent', { percent: remainingPercentOf(win) })
          const reset = win.resetsAt == null ? '' : ` · ${countdown(win.resetsAt, t)}`
          return `${label} ${remaining}${reset}`
        }).join('\n') : t(message ?? (requestFailed ? 'requestFailed' : busy ? 'loading' : 'nav'))
        return h('span', { className: 'dsh-codex-bar' },
          h('style', null, BAR_STYLE),
          release && h('button', { type: 'button', onClick: release, title: t('release'),
            'aria-label': t('release'), style: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 16 } }, '▷'),
          h('button', { type: 'button', disabled: busy, onClick: store.refresh,
            'aria-label': t('refresh'), title: t('refresh'), 'aria-busy': busy },
            h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
              stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true },
              h('path', { d: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6' }))),
          h(open ? 'button' : 'span', { ...(open && { type: 'button', onClick: open }), title: tooltip(),
            onMouseEnter: e => { e.currentTarget.title = tooltip() } },
            windows.length ? windows.map((win, i) => {
              const percent = remainingPercentOf(win)
              return h(React.Fragment, { key: i }, i ? ', ' : '', windowLabel(win.limitSeconds, compact), ' ',
                h('span', { style: { color: remainingColor(percent) } }, `${percent}%`))
            }) : busy ? '…' : '--'),
        )
      }

      /**
       * The Codex quota page.
       * @param props - the settings-section runtime props, localized `t`, and the
       *   injected `getLocale` reader (used only for month-name date formatting).
       * @returns the section shell, the snapshot card, and the confirmation modal.
       */
      function CodexQuotaPage(props) {
        const { t, getLocale } = props
        const locale = typeof getLocale === 'function' ? getLocale() : undefined
        const { view, busy, requestFailed, now } = useQuota(props.store)
        const { refresh } = props.store
        const [expanded, setExpanded] = React.useState(false)
        const [confirm, setConfirm] = React.useState(undefined)
        const [result, setResult] = React.useState(undefined)
        const groupId = React.useId()

        /** Open the confirmation with a fresh idempotency key; retries inside the dialog reuse it. */
        const openConfirm = (credit) => {
          setConfirm({
            credit,
            redeemRequestId: globalThis.crypto.randomUUID(),
            submitting: false,
            failed: false,
          })
        }

        /** Close the dialog unless a redemption is in flight; closing discards the key. */
        const closeConfirm = () => {
          if (confirm?.submitting) return
          setConfirm(undefined)
        }

        /**
         * Spend the confirmed credit. The outcome is displayed as a result line,
         * then an ordinary read (no `refresh`) picks up the Host's post-consume
         * cache state. A failure keeps the dialog and its idempotency key alive for
         * a retry.
         */
        const submitConfirm = async () => {
          if (confirm === undefined || confirm.submitting) return
          const current = confirm
          setConfirm({ ...current, submitting: true, failed: false })
          try {
            const response = await fetch(CONSUME_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(consumePayload(current)),
            })
            if (!response.ok) throw new Error(`codex-live: consume HTTP ${response.status}`)
            const body = await response.json()
            // Keep the raw outcome so the line follows the active locale if it changes.
            setResult({ outcome: body?.outcome, windowsReset: body?.windowsReset })
            setConfirm(undefined)
            props.store.afterRedemption()
          } catch {
            setConfirm(previous => previous === undefined
              ? undefined
              : { ...previous, submitting: false, failed: true })
          }
        }

        const ok = view?.status === 'ok' ? view : undefined
        const credits = ok?.credits
        const items = credits?.items
        const decorated = decorateCredits(items, now)
        const sorted = decorated.sorted
        const nearestCredit = decorated.nearest
        const expiringSoon = new Set(decorated.expiringSoonIds)

        /** One retry/message block shared by the request and domain error states. */
        const notice = (lines, options = {}) => h(
          'div',
          { className: 'dsh-codex-quota-message', role: 'status', 'aria-live': 'polite' },
          ...lines.map((line, index) => h('span', { key: String(index) }, line)),
          options.detail !== undefined && h('span', { className: 'dsh-codex-quota-detail' }, options.detail),
          typeof options.path === 'string'
            && h('span', { className: 'dsh-codex-quota-path' }, t('credentialFile', { path: options.path })),
          options.codexHint === true && h('span', null, t('runCodex')),
          options.retry !== false && h(Button, {
            variant: 'outline',
            size: 'sm',
            onClick: refresh,
            disabled: busy,
          }, t('retry')),
        )

        /** The window rows: label, remaining text, used-fill progress, reset instant. */
        const renderWindow = (window, index) => {
          const remaining = remainingPercentOf(window)
          const used = 100 - remaining
          const color = remainingColor(remaining)
          const remainingLabel = t('remainingPercent', { percent: remaining })
          return h(
            'div',
            { key: `${index}-${window.limitSeconds ?? 'window'}`, className: 'dsh-codex-quota-window' },
            h('span', { className: 'dsh-codex-quota-window-label' }, windowLabel(window.limitSeconds, t)),
            h('span', { className: 'dsh-codex-quota-window-remaining', style: { color } }, remainingLabel),
            h(
              'div',
              {
                className: 'dsh-codex-quota-progress',
                role: 'progressbar',
                'aria-valuemin': 0,
                'aria-valuemax': 100,
                'aria-valuenow': used,
                'aria-label': remainingLabel,
              },
              h('span', { className: 'dsh-codex-quota-progress-fill', style: { width: `${used}%`, backgroundColor: color } }),
            ),
            h(
              'span',
              { className: 'dsh-codex-quota-reset' },
              window.resetsAt === undefined
                ? ''
                : t('resetAt', { time: formatInstant(window.resetsAt, now, t, locale) }),
            ),
          )
        }

        /** The expanded credit region: unknown details, empty state, or the sorted list. */
        const renderCredits = () => {
          if (items === null) {
            return h(
              'div',
              { className: 'dsh-codex-quota-message' },
              h('span', null, t('creditsUnavailable', { count: credits.availableCount })),
              h(Button, { variant: 'outline', size: 'sm', onClick: refresh, disabled: busy }, t('retry')),
            )
          }
          if (sorted.length === 0) {
            return h(
              'div',
              { className: 'dsh-codex-quota-message' },
              h('span', null, t('creditsEmpty')),
            )
          }
          return h(
            'div',
            { className: 'dsh-codex-quota-credit-list' },
            sorted.map((credit) => {
              const nearest = credit.id === nearestCredit?.id
              const warn = expiringSoon.has(credit.id)
              return h(
                'div',
                { key: credit.id, className: 'dsh-codex-quota-credit' },
                h(
                  'div',
                  { className: 'dsh-codex-quota-credit-copy' },
                  h(
                    'span',
                    {
                      className: 'dsh-codex-quota-credit-title',
                      'data-nearest': nearest ? 'true' : undefined,
                    },
                    credit.title.length > 0 ? credit.title : t('creditFallback'),
                    nearest && h('span', { className: 'dsh-codex-quota-sr' }, t('nearestExpiry')),
                  ),
                  credit.description !== undefined
                    && h('span', { className: 'dsh-codex-quota-credit-description' }, credit.description),
                  h(
                    'span',
                    {
                      className: withWarn('dsh-codex-quota-credit-expiry', warn),
                      'data-nearest': nearest ? 'true' : undefined,
                    },
                    credit.expiresAt === undefined
                      ? t('neverExpires')
                      : t('expiryAt', { time: formatInstant(credit.expiresAt, now, t, locale) }),
                  ),
                ),
                h(Button, {
                  variant: 'outline',
                  size: 'sm',
                  onClick: () => { openConfirm(credit) },
                }, t('use')),
              )
            }),
          )
        }

        /** The second-confirmation dialog, including the "earlier credit" advisory. */
        const renderConfirm = () => {
          if (confirm === undefined) return null
          const credit = confirm.credit
          const hasEarlier = nearestCredit !== undefined
            && credit.expiresAt !== undefined
            && nearestCredit.expiresAt !== undefined
            && credit.expiresAt > nearestCredit.expiresAt
          const expirySoon = credit.expiresAt !== undefined
            && credit.expiresAt - now <= EXPIRING_SOON_MS
          const windows = ok?.windows ?? []
          const summary = windowSummary(windows, t)
          return h(
            Modal,
            {
              open: true,
              onClose: closeConfirm,
              title: t('confirmTitle'),
              closeLabel: t('close'),
              footer: h(
                React.Fragment,
                null,
                h(Button, {
                  variant: 'outline',
                  onClick: closeConfirm,
                  disabled: confirm.submitting,
                }, t('cancel')),
                h(Button, {
                  variant: 'primary',
                  onClick: () => { void submitConfirm() },
                  disabled: confirm.submitting,
                  'aria-busy': confirm.submitting || undefined,
                }, confirm.submitting ? t('redeeming') : t('redeem')),
              ),
            },
            h(
              'div',
              { className: 'dsh-codex-quota-confirm' },
              h('p', null, summary.length > 0 ? t('confirmBody', { windows: summary }) : t('confirmBodyGeneric')),
              credit.expiresAt !== undefined && h('p', {
                className: expirySoon ? 'dsh-codex-quota-warn' : undefined,
              }, t('expirySentence', { time: formatInstant(credit.expiresAt, now, t, locale) })),
              hasEarlier && h('p', { className: 'dsh-codex-quota-warn' },
                t('confirmEarlier', { time: formatInstant(nearestCredit.expiresAt, now, t, locale) })),
              confirm.failed && h('p', {
                className: 'dsh-codex-quota-error',
                role: 'status',
                'aria-live': 'polite',
              }, t('redeemFailed')),
            ),
          )
        }

        /** Everything the card shows while no snapshot is available yet. */
        const renderUnavailable = () => {
          if (requestFailed) return notice([t('requestFailed')])
          if (view === undefined) return notice([t('loading')], { retry: false })
          if (view.status === 'no-credential') {
            return notice([t('noCredential')], { path: authPathOf(view), codexHint: true })
          }
          if (view.status === 'token-expired') {
            return notice([t('tokenExpired')], { path: authPathOf(view), codexHint: true })
          }
          if (view.status === 'no-plan') return notice([t('noPlan')])
          if (view.status === 'upstream-error') {
            return notice([t('upstreamError')], { detail: typeof view.detail === 'string' ? view.detail : undefined })
          }
          return notice([t('requestFailed')])
        }

        /** The full account card once the Host returned an `ok` snapshot. */
        const renderOk = () => h(
          'div',
          { className: 'dsh-codex-quota-card' },
          h(
            'div',
            { className: 'dsh-codex-quota-head' },
            h(
              'div',
              { className: 'dsh-codex-quota-identity' },
              h('span', { className: 'dsh-codex-quota-brand' }, 'OpenAI Codex (live)'),
              (ok.plan.length > 0 || ok.email.length > 0) && h(
                'span',
                { className: 'dsh-codex-quota-meta' },
                ok.plan.length > 0 && h('span', { key: 'plan' }, ok.plan),
                ok.plan.length > 0 && ok.email.length > 0
                  && h('span', { key: 'dot', className: 'dsh-codex-quota-dot', 'aria-hidden': true }, '·'),
                ok.email.length > 0 && h('span', {
                  key: 'email',
                  className: 'dsh-codex-quota-email',
                  title: ok.email,
                }, ok.email),
              ),
            ),
            h(Button, {
              variant: 'outline',
              size: 'sm',
              className: 'dsh-codex-quota-refresh',
              onClick: refresh,
              disabled: busy,
              'aria-busy': busy || undefined,
            }, t('refresh')),
          ),
          h('span', {
            className: 'dsh-codex-quota-updated',
            role: 'status',
            'aria-live': 'polite',
          }, t('updatedAt', { time: clockLabel(ok.fetchedAt) })),
          result !== undefined && h('div', {
            className: 'dsh-codex-quota-result',
            role: 'status',
            'aria-live': 'polite',
          }, outcomeText(result.outcome, result.windowsReset, t)),
          h('div', { className: 'dsh-codex-quota-windows' }, ok.windows.map(renderWindow)),
          h('div', { className: 'dsh-codex-quota-divider' }),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-codex-quota-toggle',
              id: `${groupId}-toggle`,
              'aria-expanded': expanded,
              'aria-controls': `${groupId}-credits`,
              onClick: () => { setExpanded(value => !value) },
            },
            h('span', { className: 'dsh-codex-quota-chevron', 'aria-hidden': true }, '▸'),
            h('span', null, t('creditsToggle', { count: credits.availableCount })),
          ),
          expanded && h(
            'div',
            {
              id: `${groupId}-credits`,
              role: 'group',
              'aria-labelledby': `${groupId}-toggle`,
            },
            renderCredits(),
          ),
          renderConfirm(),
        )

        return h(
          React.Fragment,
          null,
          h('style', null, STYLE),
          h(
            'section',
            { className: 'dsh-codex-quota-section', 'aria-label': t('nav') },
            h('h2', { className: 'dsh-codex-quota-title' }, t('nav')),
            h('p', { className: 'dsh-codex-quota-intro' }, t('intro')),
            ok !== undefined
              ? renderOk()
              : h('div', { className: 'dsh-codex-quota-card' }, renderUnavailable()),
          ),
        )
      }


      return {
        inject: ['slots', 'locale'],
        apply(ctx) {
          const t = ctx.locale.bind(NS)
          ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'codex-live: quota dictionaries')
          ctx.inject(['uiConversation'], scope => {
            scope.uiConversation.events.register(searchDefinition(t))
          })
          ctx.inject(['configForms'], scope => {
            const form = scope.configForms.get('codex-live')
            const settings = {
              subscribe: notify => form.subscribe(notify),
              snapshot: () => form.getSnapshot(),
              save: (key, value, revision) => form.mutate([{ op: 'set', path: [key], value }], revision),
            }
            scope.effect(() => scope.configForms.whileServed(['codex-live'], () =>
              scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
                name: 'plugins.bundle.config', key: '@ffff2004-dsh-packages/codex-live', locale: NS,
                inject: () => ({ store: settings }),
              }, PluginSettings))))
          })
          const store = quotaStore()
          ctx.inject(['sessions', 'modelDirectories'], scope => {
            // Route discovery must not read credentials or query usage for other providers.
            let lookup
            function getRoute() {
              lookup ??= fetch(`${QUOTA_URL}?routeOnly=1`, { cache: 'no-store' })
                .then(response => response.ok ? response.json() : undefined)
                .then(body => {
                  if (!body?.route) lookup = undefined
                  return body?.route
                }).catch(() => { lookup = undefined })
              return lookup
            }
            scope.slots.inject('conversation.input.right', () => scope.slots.register({
              name: 'conversation.input.right', id: 'codex-quota', order: 10, locale: NS,
              inject: sessionId => ({
                sessionId,
                directory: scope.modelDirectories.directoryFor(sessionId).store,
                source: scope.sessions.binding(sessionId)?.eventSource,
                open: scope.get('settingsNavigation') ? () => scope.get('settingsNavigation')?.open({ section: 'codex-quota' }) : undefined,
                store, getRoute, t,
              }),
            }, QuotaControl))
          })
          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'codex-quota',
            order: -5,
            label: () => t('nav'),
            locale: NS,
            // The section label and the page copy follow the slot's locale seat;
            // this reader only lets date formatting pick month names.
            inject: () => ({ store, getLocale: () => ctx.locale.getSnapshot().active }),
          }, CodexQuotaPage))
        },
        // Extra test surface only: Cordis ignores unknown factory fields.
        __test: {
          windowLabel,
          formatInstant,
          decorateCredits,
          remainingPercentOf,
          remainingColor,
          outcomeText,
          consumePayload,
          authPathOf,
          windowSummary,
          zh,
          en,
          tZh,
          tEn,
        },
      }
    },
  })
})()
