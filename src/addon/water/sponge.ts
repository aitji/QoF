import { deferInteraction } from "../../core/interaction"
import {
    type PlayerInteractWithBlockBeforeEvent,
    BlockComponentTypes, FluidType, GameMode, ItemStack
} from "@minecraft/server"
import { addItem, checkPerm, createThrottle, disSqu, isCreative, playSound, reduceItem, swing } from "../../lib"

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

    if (!checkPerm(player)) return
    if (throttled(player.id, isFirstEvent, block)) return
    const canSwap = () => {
        const fluid = block.getComponent(BlockComponentTypes.FluidContainer)
        if (!fluid) return false
        const level = fluid.fillLevel
        return (
            level <= 0 ||
            block.permutation.getState('cauldron_liquid') === 'water'
        ) && (isWet ? level < 6 : level > 0)
    }
    if (!canSwap()) return

    const { permutation, dimension, location } = block
    const states = permutation.getAllStates()

    deferInteraction(data, (hand, cur) => {
        let changed = false
        try {
            if (!player.isValid) return
            if (!checkPerm(player)) return

            const mode = player.getGameMode()
            if (mode !== GameMode.Survival && mode !== GameMode.Creative) return
            if (player.dimension.id !== dimension.id || disSqu(player.location, location) > 64) return
            if (!block.permutation.matches(permutation.type.id, states)) return

            if (!cur || cur.typeId !== typeId) return

            if (!canSwap()) return
            const fluid = block.getComponent(BlockComponentTypes.FluidContainer)!
            if (fluid.fillLevel > 0 && fluid.getFluidType() !== FluidType.Water) return

            const next = isCreative(player) ? undefined : swapSponge(cur, isWet)
            const stacked = cur.amount > 1

            changed = true
            if (isWet) fluid.setFluidType(FluidType.Water)
            block.setPermutation(block.permutation.withState('fill_level', isWet ? 6 : 0))

            if (next && !hand.write(stacked ? reduceItem(cur) : next)) throw new Error('setEqu returned false')
            changed = false

            if (next && stacked) addItem(player, next)
            swing(player, hand.hand)
            playSound(dimension, block.center(), { ID: isWet ? 'cauldron.fillwater' : 'cauldron.takewater' })
        } catch {
            if (changed) block.setPermutation(permutation)
        }
    }, { cancelVanilla: true })
}
