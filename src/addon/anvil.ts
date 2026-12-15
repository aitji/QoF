import { claimInteraction, deferInteraction, interactionHand, interactionKey, reportedHand, type HandContext } from "../core/interaction"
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
const repairing = new Map<string, Pick<HandContext, 'slot' | 'hand' | 'hotbar'> & { key: string }>()
export const anvil_playerLeave = (id: string) => repairing.delete(id)
export const anvil_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, itemStack, isFirstEvent, block } = data
    const held = repairing.get(player.id)
    const holding = !isFirstEvent && held?.key === interactionKey(data) &&
        Object.prototype.hasOwnProperty.call(REPAIRABLE_ANVIL, block.typeId) &&
        (held.hand !== 'main' || held.hotbar === player.selectedSlotIndex) &&
        (!reportedHand(data) || reportedHand(data) === held.slot) &&
        (!itemStack || itemStack.typeId === ITEM_TYPEID) && !player.isSneaking && checkPerm(player)
    if (!holding) repairing.delete(player.id)
    const suppressHeld = () => {
        if (holding && claimInteraction(data))
            data.cancel = true
    }

    if (holding && (!itemStack || !REPAIRABLE_ANVIL[block.typeId])) return suppressHeld()
    if (itemStack?.typeId !== ITEM_TYPEID || player.isSneaking) return

    if (!checkPerm(player)) return

    const currType = block.typeId
    const nextType = REPAIRABLE_ANVIL[currType]
    if (!nextType) return
    if (throttled(player.id, isFirstEvent, block)) return suppressHeld()

    const state = block.permutation.getState('minecraft:cardinal_direction') as Direction
    if (!state) return suppressHeld()
    const anvilPerm = getCache(nextType, state)
    if (!anvilPerm) return suppressHeld()
    const origin = interactionHand(data)
    if (!origin) return suppressHeld()

    const started = deferInteraction(data, (hand, current) => {
        const feedback = () => {
            block.setPermutation(anvilPerm)

            const center = block.center()
            const dim = player.dimension

            playSound(dim, center, REPAIR_SOUND)
            dim.spawnParticle("minecraft:wind_explosion_emitter", center)
        }

        if (isCreative(player)) return feedback()

        if (current && hand.write(reduceItem(current))) feedback()
    }, { cancelVanilla: true })
    if (started) repairing.set(player.id, { key: interactionKey(data), slot: origin.slot, hand: origin.hand, hotbar: origin.hotbar })
    else suppressHeld()
}
