import type { Block, Player, Vector2, Vector3 } from "@minecraft/server"
import { cache, clamp, disSqu, getHeld, neighbour, RUNTIME } from "../../lib"
import { blockKey, lifecycle, lightMap, suppressUntil, writes } from "./state"
import { clsLight, forget } from "./storage"

const viewRay = { maxDistance: 6, includePassableBlocks: true }
const viewCooldown = clamp(RUNTIME.INTERVAL_DELAY, 8, 20)
const recheckDelay = Math.max(RUNTIME.LIGHT.RESCAN_TICK, 4 * RUNTIME.INTERVAL_DELAY)
type PlayerView = { dim: string, head: Vector3, rotation: Vector2, targets: string[], recheckAt: number }
const views = new Map<string, PlayerView>()
let watched = new Set<string>()

export const isWatched = (key: string) => watched.has(key)
export const forgetPlayerView = (id: string) => views.delete(id)
export const invalidateNearbyViews = (block: Block) => {
    const center = block.center()
    const dim = block.dimension.id
    for (const [id, view] of views)
        if (view.dim === dim && disSqu(view.head, center) <= (viewRay.maxDistance + 1) ** 2)
            views.delete(id)
}

const clearTarget = (block: Block, key: string) => {
    const entry = lightMap.get(key)
    if (!entry) return
    if (!writes.get(key)?.initial) clsLight(block, entry)
    forget(key)
}

const updatePlayerView = (player: Player, tick: number, current: Set<string>) => {
    const mainhand = getHeld(player)
    if (!mainhand || mainhand.hasTag('minecraft:is_tool')) {
        forgetPlayerView(player.id)
        return
    }

    const head = player.getHeadLocation()
    const rotation = player.getRotation()
    const dim = player.dimension.id
    const prev = views.get(player.id)
    if (prev && prev.dim === dim && tick < prev.recheckAt && disSqu(prev.head, head) === 0 &&
        prev.rotation.x === rotation.x && prev.rotation.y === rotation.y) {
        for (const key of prev.targets) current.add(key)
        return
    }

    const hit = player.getBlockFromViewDirection(viewRay)
    const targets: string[] = []
    let recheckAt = tick + recheckDelay
    if (hit) {
        const key = blockKey(hit.block)
        if (lightMap.has(key)) recheckAt = tick
        targets.push(key)
        current.add(key)
        clearTarget(hit.block, key)

        const placement = neighbour(hit.block, hit.face)
        if (placement) {
            const placementKey = blockKey(placement)
            targets.push(placementKey)
            current.add(placementKey)
            clearTarget(placement, placementKey)
        }
    }

    views.set(player.id, { dim, head, rotation, targets, recheckAt })
}

export const light_updateView = (tick: number) => {
    if (lifecycle.restoring) return
    const current = new Set<string>()
    for (const player of cache.getCachedPlayers()) {
        try { updatePlayerView(player, tick, current) }
        catch { }
    }
    for (const key of watched)
        if (!current.has(key)) suppressUntil(key, tick + viewCooldown)
    watched = current
}
