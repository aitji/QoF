import { deferInteraction } from "../core/interaction"
import {
    type PlayerInteractWithBlockBeforeEvent,
    BlockComponentTypes
} from "@minecraft/server"
import { applyItemDamage, checkPerm, checkRandom, createThrottle, playSound, RUNTIME, isCreative } from "../lib"

const {
    BLOCK_INTERACTION_DELAY,
    WAXED_OF: { DURABILITY }
} = RUNTIME

const throttled = createThrottle(BLOCK_INTERACTION_DELAY)
export const waxedOff_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { block, player, itemStack, isFirstEvent } = data
    if (throttled(player.id, isFirstEvent, block)) return
    if (!checkPerm(player)) return

    if (!itemStack?.hasTag('minecraft:is_axe') || !block.typeId.endsWith('_sign')) return

    const sign = block.getComponent(BlockComponentTypes.Sign)
    if (!sign?.isWaxed) return

    deferInteraction(data, (hand, current) => {
        if (!current || !sign.isWaxed) return
        if (DURABILITY && !isCreative(player)) {
            const { changed, item } = applyItemDamage(player, current.clone())
            if (changed && !hand.write(item)) return
        }

        const dim = player.dimension
        const center = block.center()

        sign.setWaxed(false)
        playSound(dim, center, { ID: "copper.wax.off", VOLUME: 1.0, PITCH: [0.8, 1.2] })

        const particles = checkRandom([15, 20])
        for (let i = 0; i < particles; i++) dim.spawnParticle("qof:wax_off", center)
    }, { cancelVanilla: false })
}
