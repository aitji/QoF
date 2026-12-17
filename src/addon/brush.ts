import { deferInteraction, interactionHand } from "../core/interaction"
import {
    type PlayerInteractWithBlockBeforeEvent,
    BlockPermutation, GameMode, system
} from "@minecraft/server"
import { applyItemDamage, checkPerm, disSqu, floorLoc, RUNTIME, sumLoc } from "../lib"

const { DEBUG, BRUSH_CLEANING: { DURABILITY, BRUSH_TICK, BRUSH_GAP } } = RUNTIME
const progress = new Map<string, { key: string, start: number, last: number }>()
export const brush_playerLeave = (id: string) => {
    progress.delete(`${id}:main`)
    progress.delete(`${id}:off`)
}
export const brush_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, block, itemStack, isFirstEvent } = data
    const { id } = player
    const origin = interactionHand(data)
    if (!origin) return
    const progressId = `${id}:${origin.hand}`
    const { typeId } = block
    const cleanId = typeId.replace('mossy_', '')
    const target = cleanId === 'minecraft:cobblestone_stairs'
        ? 'minecraft:stone_stairs'
        : cleanId

    if (
        itemStack?.typeId !== 'minecraft:brush' ||
        cleanId === typeId ||
        !checkPerm(player)
    ) return progress.delete(progressId)

    const slot = `${origin.slot}:${origin.hand === "main" ? origin.hotbar : ""}`
    const { dimension, location } = block
    const key = `${dimension.id}:${location.x},${location.y},${location.z}:${typeId}:${slot}`
    const tick = system.currentTick
    const hold = progress.get(progressId)

    if (isFirstEvent || !hold || hold.key !== key || tick - hold.last > BRUSH_GAP) {
        const fresh = { key, start: tick, last: tick }
        progress.set(progressId, fresh)

        system.runTimeout(() => (progress.get(progressId) === fresh) && progress.delete(progressId), BRUSH_TICK + BRUSH_GAP + 1)
        return
    }

    hold.last = tick
    if (tick - hold.start < BRUSH_TICK) return
    progress.delete(progressId)

    const { permutation, isWaterlogged } = block
    const states = permutation.getAllStates()
    let next: BlockPermutation
    try {
        const base = BlockPermutation.resolve(target)
        const copy = base.getAllStates()
        for (const [name, value] of Object.entries(states)) {
            if (!Object.prototype.hasOwnProperty.call(copy, name)) continue
            if (typeof value === 'string' && value.includes('mossy')) continue
            copy[name] = value
        }
        next = BlockPermutation.resolve(target, copy)
        if (next.matches(typeId, states)) return
    } catch { return }
    deferInteraction(data, (hand, cur) => {
        let changed = false
        try {
            if (!player.isValid || !checkPerm(player)) return
            const mode = player.getGameMode()
            if (mode !== GameMode.Survival && mode !== GameMode.Creative) return
            if (player.dimension.id !== dimension.id || disSqu(player.location, location) > 64) return
            if (!block.permutation.matches(permutation.type.id, states) || block.isWaterlogged !== isWaterlogged) return
            if (cur?.typeId !== 'minecraft:brush') return

            block.setPermutation(next)
            changed = true
            if (block.isWaterlogged !== isWaterlogged) block.setWaterlogged(isWaterlogged)

            if (DURABILITY && mode === GameMode.Survival) {
                const worn = applyItemDamage(player, cur.clone())
                const item = worn.item.typeId === 'minecraft:air' ? undefined : worn.item
                if (worn.changed && !hand.write(item)) throw new Error('Brush update failed')
            }

            changed = false
            try { block.dimension.spawnParticle('qof:crop_growth_emitter', block.center()) } catch { }
        } catch (e) {
            if (changed) {
                block.setPermutation(permutation)
                if (block.isWaterlogged !== isWaterlogged) block.setWaterlogged(isWaterlogged)
            }
            if (DEBUG) console.warn('[BRUSH] failed to clean block', e)
        }
    }, { cancelVanilla: false })
}
