import type { Library } from '../types'

/**
 * 标签页 id：同一篇文档在同一个库里的唯一标识。
 *
 * path 来源（桌面版）用绝对根路径做作用域——否则两个不同目录下的
 * `README.md` 会得到同一个 id，打开第二个时只会切回旧标签。
 * 其余来源没有稳定的路径标识，退回 rootName（与历史会话保持一致）。
 */
export function tabId(lib: Library, path: string): string {
  const origin = lib.origin
  const scope = origin?.kind === 'path' && origin.root ? origin.root : lib.rootName
  return `${scope}::${path}`
}

/**
 * 会话恢复结束时选哪个标签做前台：
 * - 优先上次的 activeId；
 * - 如果它已经在恢复途中被用户关掉，退回最后一个仍然存在的标签；
 * - 一个都不剩时返回 null。
 * 返回的 id 一定在 aliveIds 里，避免 activeId 指向已关闭的标签导致内容区空白。
 */
export function pickRestoredActiveId(
  openedIds: string[],
  aliveIds: string[],
  preferredId: string | null,
): string | null {
  const alive = openedIds.filter((id) => aliveIds.includes(id))
  if (preferredId && alive.includes(preferredId)) return preferredId
  return alive[alive.length - 1] ?? null
}
