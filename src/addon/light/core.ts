import {
    type PlayerPlaceBlockAfterEvent, type PlayerBreakBlockBeforeEvent,
    type Block, type Dimension, type Vector3, type Entity, type Player,
    type EntityRemoveAfterEvent,
    EntityComponentTypes, EquipmentSlot, system, world,
    LocationInUnloadedChunkError, LocationOutOfWorldBoundariesError,
    GameMode,
    StartupEvent,
} from "@minecraft/server"
import { cache, cursor, debug, getHeld, roundRobin, RUNTIME } from "../../lib"
import { invalidateNearbyViews, isWatched } from "./view"
export { light_updateView, forgetPlayerView } from "./view"
import { cfg, clamp15, getItemLight, updateExtinguishedEffect, pickLight, isFrame, nb, shortId, isLightable, isQofLight, lightKind, ownsBlock, needVanilla, levelOf, hasChoNeig } from "./lib"
import { lifecycle, queue, lightMap, frameSet, suppressedLocs, suppressUntil, blockKey, parseKey, frameDypId, SUPP_BREAK, light_removeSource, entityLights, writes, trackOwner, untrackOwner, sourceLease, type Entry, type Kind } from "./state"
import { forget, reclaimQofLight, toVanilla, restoreFromDYP, unchanged, writeLight, clsLight } from "./storage"
import { clearRecoveryAreas, hasActiveLight, recoverLightChunk } from "./recovery"
export { isManagedLight, suppressLight, light_flush } from "./storage"
export { light_removeSource } from "./state"

const {
    ENABLED, LIGHT_ENTITY, REDUCE_LIGHT, LIGHT_FIRE_LEVEL, LIGHT_RENDER_RADIUS,
    LIGHT_RENDER_PER_PLAYER, LIGHT_PLAYER_BATCH, LIGHT_QUERY_BATCH, LIGHT_PENDING_BATCH,
    LIGHT_FRAME_BATCH, DECAY_LIGHT_TICK, LIGHT_WIKI: light,
    SKIP_RECHECK, PLUS, LIGHT_REDUCE_LINEAR, RESCAN_TICK, CLEAR_PLACEMENT
} = cfg

system.run(() => {
    clearRecoveryAreas()
    system.runJob(restoreFromDYP())
})

export const light_startup = ({ blockComponentRegistry }: StartupEvent) => {
    blockComponentRegistry.registerCustomComponent('qof:recover_light', {
        onTick({ block }) {
            if (!lifecycle.restoring && !lightMap.has(blockKey(block))) clsLight(block)
        }
    })
}

const putLight = (tick: number, block: Block, level: number, owner: string, lease: number) => {
    const key = blockKey(block)
    if ((CLEAR_PLACEMENT && isWatched(key)) || tick < (suppressedLocs.get(key) ?? 0)) return

    let entry = lightMap.get(key)
    const q = writes.get(key)

    if (!entry || !ownsBlock(block, entry)) {
        if (isQofLight(block)) entry = reclaimQofLight(key, block)
        else if (entry && !(q && unchanged(q))) {
            forget(key)
            entry = undefined
        }
    }

    if (!entry) {
        if (!isLightable(block, true)) return
        const kind = lightKind(block)
        if (kind === 'skip') return suppressUntil(key, tick + SKIP_RECHECK)
        entry = {
            ...parseKey(key), level: clamp15(level),
            isWater: block.typeId === 'minecraft:water',
            kind, scan: tick, sources: new Map(), retry: 0
        }

        lightMap.set(key, entry)
        writeLight(key, block, entry, kind, level)
    }

    entry.sources.set(owner, { level: clamp15(level), until: tick + lease })
    trackOwner(owner, key)
    entry.level = Math.max(...Array.from(entry.sources.values(), source => source.level))
}

const offsets = new Map<number, Vector3[]>()
const sowOffset = (height: number) => {
    let list = offsets.get(height)
    if (!list) {
        list = []
        for (let y = 0; y < height - 1; y++) {
            for (const [x, z] of PLUS) {
                list.push({ x, y, z })
            }
        }

        list.push({ x: 0, y: height - 1, z: 0 })
        offsets.set(height, list)
    }
    return list
}

const sowLight = (origin: Block | undefined, level: number, owner: string, height = 2, lease = sourceLease()) => {
    const prev = new Set(entityLights.get(owner))
    const next = new Set<string>()
    if (origin && level > 0) for (const offset of sowOffset(height)) {
        try {
            const block = origin.offset(offset)
            if (!block) continue
            const tick = system.currentTick
            putLight(tick, block, level, owner, lease)
            const key = blockKey(block)
            if (lightMap.get(key)?.sources.has(owner)) next.add(key)
        } catch { }
    }

    for (const key of prev) if (!next.has(key)) {
        lightMap.get(key)?.sources.delete(owner)
        untrackOwner(owner, key)
    }
}

const freeze = (key: string, entry: Entry, unloadedDimension?: Dimension) => {
    entry.retry = system.currentTick + 20
    if (unloadedDimension && !hasActiveLight(entry)) void recoverLightChunk(unloadedDimension, key, entry)
}

const stepLight = (key: string, entry: Entry) => {
    if (system.currentTick < entry.retry) return
    const write = writes.get(key)
    if (write && (write.initial || hasActiveLight(entry))) return

    let dim: Dimension | undefined
    try {
        dim = cache.getCachedDimension(entry.dim)
        if (dim.id !== entry.dim) return freeze(key, entry)

        if (write) {
            if (!dim.isChunkLoaded(entry)) freeze(key, entry, dim)
            return
        }

        const block = dim.getBlock(entry)
        if (!block) return freeze(key, entry, dim)
        if (!ownsBlock(block, entry)) {
            if (!isQofLight(block)) return forget(key)
            reclaimQofLight(key, block)
        }

        if (hasChoNeig(block)) {
            clsLight(block, entry)
            forget(key)
            suppressUntil(key, system.currentTick + SKIP_RECHECK)
            return
        }

        for (const [owner, source] of entry.sources) {
            if (source.until < system.currentTick) {
                entry.sources.delete(owner)
                untrackOwner(owner, key)
            }
        }

        entry.level = Math.max(0, ...Array.from(entry.sources.values(), source => source.level))
        if (entry.level > 0 && ENABLED) {
            let kind: Kind = entry.kind
            if (system.currentTick - entry.scan >= RESCAN_TICK) {
                kind = lightKind(block)
                entry.scan = system.currentTick
            } else if (entry.kind === 'qof' && needVanilla(block)) kind = 'vanilla'

            if (kind === 'skip') {
                clsLight(block, entry)
                forget(key)
                suppressUntil(key, system.currentTick + SKIP_RECHECK)
                return
            }

            writeLight(key, block, entry, kind, entry.level)
        } else {
            const next = levelOf(block) - LIGHT_REDUCE_LINEAR
            if (next <= 0 || !ENABLED) {
                clsLight(block, entry)
                forget(key)
            } else writeLight(key, block, entry, entry.kind, next)
        }
    } catch (e) {
        if (e instanceof LocationInUnloadedChunkError) return freeze(key, entry, dim)
        freeze(key, entry)
        if (!(e instanceof LocationOutOfWorldBoundariesError)) debug(`§7light update: ${e}`)
    }
}

// iterator find new guy
let pending = lightMap.entries()
let nextSuppClean = 0
export const light_pending = (tick: number) => {
    if (lifecycle.restoring) return
    if (tick >= nextSuppClean) {
        for (const [key, until] of suppressedLocs)
            if (until <= tick) suppressedLocs.delete(key)
        nextSuppClean = tick + 200
    }
    const count = Math.min(lightMap.size, LIGHT_PENDING_BATCH)
    for (let i = 0; i < count; i++) {
        let next = pending.next()
        if (next.done) { pending = lightMap.entries(); next = pending.next() }
        if (next.done) break
        stepLight(...next.value)
    }
}

const lightUp = (en: Entity, mainId: string | undefined, offId: string | undefined, height: number, tick: number) => {
    try {
        const main = getItemLight(mainId, en)
        const off = getItemLight(offId, en)
        updateExtinguishedEffect(en, main === null || off === null, tick)
        const b = Math.max(
            off ?? 0,
            en.getComponent(EntityComponentTypes.OnFire)
                ? LIGHT_FIRE_LEVEL
                : 0
        )
        sowLight(en.dimension.getBlock(en.location), pickLight(main ?? 0, b), en.id, height)
    } catch (e) {
        light_removeSource(en.id)
        if ( // void
            e instanceof LocationOutOfWorldBoundariesError ||
            e instanceof LocationInUnloadedChunkError
        ) return
        debug(`§7light source: ${e}`)
    }
}

let qCursor = 0
const EXCLUDED = [
    'minecraft:player', 'minecraft:xp_orb', 'minecraft:xp_bottle',
    'minecraft:command_block_minecart', 'minecraft:hopper_minecart',
    'minecraft:splash_potion'
]
export const light_entities = (tick: number) => {
    if (!ENABLED || lifecycle.restoring) return
    const players = cache.getCachedPlayers()
    lifecycle.playerCount = players.length

    for (const player of roundRobin(players, qCursor, LIGHT_QUERY_BATCH)) {
        try {
            for (const entity of player.dimension.getEntities({
                location: player.location,
                maxDistance: LIGHT_RENDER_RADIUS,
                closest: LIGHT_RENDER_PER_PLAYER,
                excludeTypes: EXCLUDED
            })) { if (!queue.has(entity.id)) queue.set(entity.id, entity) }
        } catch { }
    }

    qCursor = cursor(qCursor, players.length, LIGHT_QUERY_BATCH)
    const count = Math.min(queue.size, LIGHT_PLAYER_BATCH)
    const entries = queue.entries()
    for (let i = 0; i < count; i++) {
        const next = entries.next()
        if (next.done) break
        const [id, en] = next.value
        queue.delete(id)
        try {
            if (!en || !en.isValid) {
                light_removeSource(id)
                continue
            }

            if (en.typeId === 'minecraft:item') lightUp(en, en.getComponent(EntityComponentTypes.Item)?.itemStack?.typeId, undefined, 2, tick)
            else {
                const fire = en.getComponent(EntityComponentTypes.OnFire) ? LIGHT_FIRE_LEVEL : 0
                const glow = LIGHT_ENTITY[en.typeId]?.light ?? 0
                sowLight(en.dimension.getBlock(en.location), pickLight(glow, fire), id)
            }
        } catch { light_removeSource(id) }
    }
}

export const light_player = (player: Player, tick: number) => {
    if (!ENABLED || lifecycle.restoring) return
    if (cache.getPlayer(player, 'gameMode') === GameMode.Spectator) return

    try { lightUp(player, getHeld(player)?.typeId, getHeld(player, EquipmentSlot.Offhand)?.typeId, 3, tick) }
    catch { light_removeSource(player.id) }
}

export const light_entityRemove = ({ removedEntityId }: EntityRemoveAfterEvent) => light_removeSource(removedEntityId)
export const light_playerPlaceBlock = ({ block }: PlayerPlaceBlockAfterEvent) => {
    const key = blockKey(block)
    forget(key)

    if (!ENABLED) return
    if (CLEAR_PLACEMENT) invalidateNearbyViews(block)
    suppressUntil(key, system.currentTick + SUPP_BREAK)
    if (block && block.typeId === 'minecraft:scaffolding') {
        const below = nb(block, 0, -1, 0)
        const entry = below && lightMap.get(blockKey(below))
        if (below && entry && entry.kind === 'qof') toVanilla(below, entry)
    }

    if (isFrame(block)) {
        frameSet.add(key)
        world.setDynamicProperty(frameDypId(key), 1)
    }
}

let frames = frameSet.values()
export const light_processFrames = () => {
    if (!ENABLED || lifecycle.restoring) return
    const count = Math.min(frameSet.size, LIGHT_FRAME_BATCH)
    const lease = (Math.ceil(frameSet.size / LIGHT_FRAME_BATCH) + DECAY_LIGHT_TICK + 2) * Math.max(1, RUNTIME.INTERVAL_DELAY)

    for (let i = 0; i < count; i++) {
        let next = frames.next()
        if (next.done) { frames = frameSet.values(); next = frames.next() }
        if (next.done) break
        const key = next.value
        const own = frameDypId(key)
        try {
            const pos = parseKey(key)
            const block = cache.getCachedDimension(pos.dim)?.getBlock(pos)
            if (!block) continue
            if (!isFrame(block)) {
                world.setDynamicProperty(own, undefined)
                frameSet.delete(key)
                light_removeSource(own)
                continue
            }

            // new api update:
            // const component = block.getComponent('minecraft:item_frame')
            // const item = component?.getFramedItem?.()
            const item = block.getItemStack(1, true)

            const data = item && light[shortId(item.typeId)]
            const wet = block.isWaterlogged
            const level = data && (data.inLiquid === undefined || data.inLiquid === wet) ? data.light ?? 0 : 0
            sowLight(block, clamp15(level * REDUCE_LIGHT), own, 2, lease)
        } catch { }
    }
}

export const light_playerBreakBlock = ({ block }: PlayerBreakBlockBeforeEvent) => {
    if (CLEAR_PLACEMENT) invalidateNearbyViews(block)
    suppressUntil(blockKey(block), system.currentTick + SUPP_BREAK)
}
