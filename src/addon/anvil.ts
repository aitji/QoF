import { deferInteraction } from "../core/interaction"
import {
    type PlayerInteractWithBlockBeforeEvent,
    type Direction,
    BlockPermutation
} from "@minecraft/server"
import { RUNTIME, checkPerm, createThrottle, isCreative, playSound, reduceItem } from "../lib"
const { DEBUG, REPAIR_ANVIL: { ITEM_TYPEID, REPAIRABLE_ANVIL, REPAIR_SOUND, REPAIR_HELD_DELAY } } = RUNTIME

// helper
const permCache = new Map<string, BlockPermutation | null>()
function getCache(typeId: string, direction: Direction): BlockPermutation | null {
    const key = `${typeId}:${direction}`
    const cached = permCache.get(key)
    if (cached !== undefined) return cached

    let perm: BlockPermutation | null = null
    try { perm = BlockPermutation.resolve(typeId).withState('minecraft:cardinal_direction', direction) }
    catch (e) { if (DEBUG) console.warn('[ANVIL] failed to resolve permutation for', typeId, e) }

    permCache.set(key, perm)
    return perm
}

const throttled = createThrottle(REPAIR_HELD_DELAY)
export const anvil_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, itemStack, isFirstEvent, block } = data
    if (itemStack?.typeId !== ITEM_TYPEID || player.isSneaking) return

    if (throttled(player.id, isFirstEvent)) return
    if (!checkPerm(player)) return

    const currType = block.typeId
    const nextType = REPAIRABLE_ANVIL[currType]
    if (!nextType) return

    const state = block.permutation.getState('minecraft:cardinal_direction') as Direction
    if (!state) return

    deferInteraction(data, (hand, current) => {
        const anvilPerm = getCache(nextType, state)
        if (!anvilPerm) return

        const feedback = () => {
            block.setPermutation(anvilPerm)

            const center = block.center()
            const dim = player.dimension

            playSound(dim, center, REPAIR_SOUND)
            dim.spawnParticle("minecraft:wind_explosion_emitter", center)
        }

        if (isCreative(player)) return feedback()

        if (current && hand.write(reduceItem(current))) feedback()
    })
}
