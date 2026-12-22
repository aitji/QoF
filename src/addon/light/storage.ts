import { type Block, system, world } from "@minecraft/server"
import { cache, debug, permOf, RUNTIME } from "../../lib"
import { JOURNAL_PREFIX, type LightRecord } from "./journal"
import { SEP, bKey, frameDypId, frameSet, blockKey, parseKey, record, lightMap, legacyKeys, journal, writes, lifecycle, suppressUntil, untrackOwner, SUPP_BREAK, type Entry, type Write } from "./state"
import { clamp15, isQofLight, levelOf, ownsBlock, permFor, lightKind } from "./lib"
const { LIGHT: { ENABLED, SKIP_RECHECK } } = RUNTIME

export const unchanged = (write: Write) =>
    write.block.typeId === write.beforeType &&
    levelOf(write.block) === write.beforeLevel && (
        write.beforeType !== 'minecraft:water' ||
        write.block.permutation.getState('liquid_depth') === 0
    )

export const forget = (key: string) => {
    if (!lightMap.has(key) && !legacyKeys.has(key)) return
    journal.set(parseKey(key))

    for (const id of legacyKeys.get(key) ?? []) world.setDynamicProperty(id, undefined)
    legacyKeys.delete(key)
    writes.delete(key)

    const entry = lightMap.get(key)
    if (entry) for (const owner of entry.sources.keys()) untrackOwner(owner, key)
    lightMap.delete(key)
}

export const reclaimQofLight = (key: string, block: Block) => {
    const level = levelOf(block)
    const entry: Entry = lightMap.get(key) ?? {
        ...parseKey(key), level, kind: 'qof', isWater: false, sources: new Map(), scan: 0, retry: 0
    }
    entry.kind = 'qof'
    entry.placedLevel = level
    entry.isWater ||= block.isWaterlogged
    writes.delete(key)
    lightMap.set(key, entry)
    journal.set(entry, record(entry))
    return entry
}

export const writeLight = (key: string, block: Block, entry: Entry, kind: Entry['kind'], level: number) => {
    const nextLvl = clamp15(level)
    if (entry.kind === kind && entry.placedLevel === nextLvl && ownsBlock(block, entry)) {
        if (entry.isWater && !block.isWaterlogged) block.setWaterlogged(true)
        return
    }

    const q = writes.get(key)
    if (q) {
        q.kind = kind
        q.level = nextLvl
        return
    }

    writes.set(key, {
        block, entry, kind,
        level: nextLvl, beforeType: block.typeId,
        beforeLevel: levelOf(block),
        beforeWater: block.isWaterlogged,
        initial: !ownsBlock(block, entry)
    })
}

export const light_flush = () => {
    if (lifecycle.restoring) return

    const ready: [string, Write, LightRecord][] = []
    for (const [key, write] of writes) {
        const { entry } = write
        try {
            const dimension = cache.getCachedDimension(entry.dim)
            if (dimension.id !== entry.dim) continue
            const block = dimension.getBlock(entry)
            if (!block) continue
            write.block = block

            if (!unchanged(write)) {
                if (isQofLight(block)) reclaimQofLight(key, block)
                else forget(key)
                continue
            }

            const kind = lightKind(block)
            if (kind === 'skip') {
                clsLight(block, entry)
                forget(key)
                suppressUntil(key, system.currentTick + SKIP_RECHECK)
                continue
            }

            write.kind = kind
            write.beforeWater = block.isWaterlogged
            let lvl = 0
            for (const s of entry.sources.values())
                if (s.until >= system.currentTick)
                    lvl = Math.max(lvl, s.level)

            if (write.initial && lvl === 0) { forget(key); continue }
            const next = {
                kind: write.kind, placedLevel: lvl || write.level,
                isWater: entry.isWater || write.beforeWater
            }

            journal.set(entry, next)
            ready.push([key, write, next])
        } catch { }
    }

    const onError = (e: unknown) => debug(`§7light journal: ${e}`)
    journal.flush(onError)
    let rollback = false
    for (const [key, write, next] of ready) {
        if (!journal.isSaved(write.entry, next)) continue
        const { entry, block } = write

        try { block.setPermutation(permFor(next.kind, next.placedLevel)) }
        catch {
            journal.set(entry, record(entry))
            rollback = true
            continue
        }

        entry.kind = next.kind
        entry.placedLevel = next.placedLevel
        entry.isWater = next.isWater
        writes.delete(key)
        try { if (entry.isWater && !block.isWaterlogged) block.setWaterlogged(true) }
        catch { }
    }

    if (rollback) journal.flush(onError)
    for (const [key, ids] of legacyKeys) {
        const entry = lightMap.get(key)
        const value = entry && record(entry)
        if (!entry || !value || !journal.isSaved(entry, value)) continue
        try {
            for (const id of ids) world.setDynamicProperty(id, undefined)
            legacyKeys.delete(key)
        } catch { }
    }
}

export const clsLight = (block: Block, entry?: Entry) => {
    if (!isQofLight(block) && !(entry && ownsBlock(block, entry))) return
    block.setPermutation(permOf(entry?.isWater || block.isWaterlogged ? 'minecraft:water' : 'minecraft:air'))
}

export const isManagedLight = (block?: Block) => {
    if (!block) return false
    if (isQofLight(block)) return true
    const entry = lightMap.get(blockKey(block))
    return !!entry && ownsBlock(block, entry)
}
export const suppressLight = (block: Block, clean: boolean) => {
    if (!ENABLED) return
    const key = blockKey(block)
    const entry = lightMap.get(key)
    if (clean) clsLight(block, entry)

    forget(key)
    suppressUntil(key, system.currentTick + SUPP_BREAK)
}

export const toVanilla = (block: Block, entry: Entry) => {
    if (ownsBlock(block, entry)) writeLight(
        blockKey(block),
        block, entry,
        'vanilla', entry.level
    )
}

export function* restoreFromDYP() {
    try {
        let n = 0
        const ids = world.getDynamicPropertyIds()
        const order = [...ids.filter(id => id.startsWith(JOURNAL_PREFIX)), ...ids.filter(id => !id.startsWith(JOURNAL_PREFIX))]

        for (const id of order) {
            if (++n % 200 === 0) yield
            try {
                if (id.startsWith(JOURNAL_PREFIX)) {
                    for (const s of journal.load(id, world.getDynamicProperty(id))) {
                        const k = bKey(s.dim, s.x, s.y, s.z)
                        lightMap.set(k, { ...s, level: s.placedLevel, scan: 0, retry: 0, sources: new Map() })
                    }
                    continue
                }

                const leg = !id.includes(SEP)
                const sep = leg ? ':' : SEP
                const parts = id.split(sep)
                const prefix = parts[0]
                const at = prefix === 'chuck_unload' || prefix === 'chunk_unload' ? 2 : 1
                const dim = leg && !parts[at]?.includes(':') ? `minecraft:${parts[at]}` : parts[at]
                const pos = { dim, x: +parts[at + 1], y: +parts[at + 2], z: +parts[at + 3] }

                if (!dim || ![pos.x, pos.y, pos.z].every(Number.isFinite)) continue
                const key = bKey(dim, pos.x, pos.y, pos.z)
                if (prefix === 'frame') {
                    frameSet.add(key)
                    if (leg) {
                        world.setDynamicProperty(frameDypId(key), 1)
                        world.setDynamicProperty(id, undefined)
                    }
                } else if (prefix === 'managed') {
                    const val = world.getDynamicProperty(id)
                    if (typeof val !== 'string') continue

                    const data = JSON.parse(val)
                    if (
                        !['qof', 'vanilla'].includes(data.kind) ||
                        !Number.isInteger(data.level) ||
                        data.level < 0 ||
                        data.level > 15 ||
                        typeof data.isWater !== 'boolean'
                    ) continue

                    if (lightMap.get(key)?.placedLevel === undefined) {
                        const entry: Entry = {
                            ...pos, kind: data.kind, level: data.level,
                            placedLevel: data.level, isWater: data.isWater,
                            scan: 0, retry: 0, sources: new Map()
                        }

                        lightMap.set(key, entry)
                        journal.set(entry, record(entry))
                    }
                    let prev = legacyKeys.get(key)
                    if (!prev) legacyKeys.set(key, prev = new Set())
                    prev.add(id)
                } else if (['light', 'chuck_unload', 'chunk_unload', 'frozen', 'vanilla'].includes(prefix)) {
                    let ids = legacyKeys.get(key)
                    if (!ids) legacyKeys.set(key, ids = new Set())
                    ids.add(id)

                    let entry = lightMap.get(key)
                    if (!entry) {
                        entry = {
                            ...pos, kind: prefix === 'vanilla' ? 'vanilla' : 'qof',
                            level: 0, isWater: parts[at + (prefix === 'vanilla' ? 4 : 5)] === 'true',
                            scan: 0, retry: 0, sources: new Map()
                        }
                        lightMap.set(key, entry)
                    } else if (prefix === 'vanilla' && entry.placedLevel === undefined) entry.kind = 'vanilla'
                }
            } catch (e) { debug(`§7light restore: ${e}`) }
        }
    } finally { lifecycle.restoring = false }
}
