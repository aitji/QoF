import {
    type PlayerInteractWithBlockBeforeEvent,
    BlockComponentTypes, FluidType, GameMode, ItemStack, system
} from "@minecraft/server"
import { addItem, cache, checkPerm, createThrottle, disSqu, heldAfterDelay, isCreative, playSound, reduceItem, setEqu, swing } from "../../lib"

const throttled = createThrottle(8)
const swapSponge = (item: ItemStack, isWet: boolean) => {
    const next = new ItemStack(isWet ? 'minecraft:sponge' : 'minecraft:wet_sponge', 1)
    next.nameTag = item.nameTag
    next.setLore(item.getRawLore())
    next.keepOnDeath = item.keepOnDeath
    next.lockMode = item.lockMode
    for (const id of item.getDynamicPropertyIds()) next.setDynamicProperty(id, item.getDynamicProperty(id))
    return next
}

export const sponge_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, block, itemStack, isFirstEvent } = data
    const typeId = itemStack?.typeId
    const blockId = block.typeId
    const isWet = typeId === 'minecraft:wet_sponge'
    const isDry = typeId === 'minecraft:sponge'

    if (!isWet && !isDry && blockId !== 'minecraft:cauldron') return
    if (data.cancel) return
    if (!isWet && !isDry) return
    if (blockId !== 'minecraft:cauldron') return

    data.cancel = true
    if (!checkPerm(player)) return
    if (throttled(player.id, isFirstEvent)) return

    const slot = cache.getPlayer(player, 'selectedSlotIndex')
    const { permutation, dimension, location } = block
    const states = permutation.getAllStates()

    system.run(() => {
        let changed = false
        try {

            if (!player.isValid) return
            if (!checkPerm(player)) return
            const selected = cache.getPlayer(player, 'selectedSlotIndex')
            if (selected !== slot) return

            const mode = cache.getPlayer(player, "gameMode")
            if (mode !== GameMode.Survival && mode !== GameMode.Creative) return
            if (player.dimension.id !== dimension.id || disSqu(player.location, location) > 64) return
            if (!block.permutation.matches(permutation.type.id, states)) return

            const cur = heldAfterDelay(player, slot)
            if (!cur || cur.typeId !== typeId) return

            const fluid = block.getComponent(BlockComponentTypes.FluidContainer)
            if (!fluid) return

            const level = fluid.fillLevel
            const fluidType = level > 0 ? fluid.getFluidType() : undefined

            if (!isWet && level <= 0) return
            if (level > 0 && fluidType !== FluidType.Water) return

            const next = isCreative(player) ? undefined : swapSponge(cur, isWet)
            const stacked = cur.amount > 1

            changed = true
            if (isWet) fluid.setFluidType(FluidType.Water)
            block.setPermutation(block.permutation.withState('fill_level', isWet ? 6 : 0))

            if (next && !setEqu(player, stacked ? reduceItem(cur) : next)) throw new Error('setEqu returned false')
            changed = false

            if (next && stacked) addItem(player, next)
            swing(player, 'main')
            playSound(dimension, block.center(), { ID: isWet ? 'cauldron.fillwater' : 'cauldron.takewater' })
        } catch {
            if (changed) block.setPermutation(permutation)
        }
    })
}
